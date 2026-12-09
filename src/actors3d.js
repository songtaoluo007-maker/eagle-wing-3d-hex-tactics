import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { axialToWorldXZ } from './hexLogic.js';

function shortestAngleDiff(current, target) {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export class Actor3D {
  constructor(unitData, rootGroup, bodyGroup, mixer, clipsMap, terrain, mount = null) {
    this.unit = unitData;
    this.root = rootGroup;
    this.bodyGroup = bodyGroup; // Visual character/mount child group (allows airborne pitch/lunge without tilting base ring!)
    this.mixer = mixer;
    this.clips = clipsMap;
    this.terrain = terrain;
    this.mount = mount; // { mixer, action, clipDur, group } for mounted cavalry (Achen)
    this.currentAction = null;
    this.currentClipName = '';
    this.dead = false;
    this.timeScale = 1.0;

    // Frame-accurate animation event & flight state ticked inside update(dt, globalTimeScale)
    this.activeClipTracker = null;
    this.activeFlight = null;
    this.activeLunge = null;
    this.hoofAudio = null;
    this.lastHoofPhase = 0;

    // Archer bow pose blending, nocked arrow visibility & weapon muzzle reference
    this.bowRig = null;       // { node, muzzle, nockedArrow, idleQuat, aimQuat, aiming, drawZ }
    this.muzzleNode = null;   // Generic ranged weapon bone (crossbow / staff / bow muzzle)
    this.flankedState = { active: false, phase: Math.random() * Math.PI * 2 };
    this.slowMoOpening = null; // { stance, elapsed, targetPitch, targetRoll, targetTwist, targetDrop, targetPush }
    this.weakpointMarker = null;
    this.hitFlashTimer = 0;
    this.hitFlashMats = [];
    this.bodyGroup.traverse((obj) => {
      if (obj.isMesh && obj.material && obj.material.emissive) {
        this.hitFlashMats.push({
          mat: obj.material,
          baseEmissive: obj.material.emissive.clone(),
          baseIntensity: obj.material.emissiveIntensity ?? 1.0
        });
      }
    });

    // Subtle ground faction ring (auxiliary accent only)
    const ringRadius = mount ? 0.88 : 0.68;
    const ringGeo = new THREE.RingGeometry(ringRadius, ringRadius + 0.13, 30);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: unitData.team === 'player' ? 0x2563eb : 0xb91c1c,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.baseRing = new THREE.Mesh(ringGeo, ringMat);
    this.baseRing.position.y = 0.05;
    this.root.add(this.baseRing);

    this.syncToGrid(true);
    this.playIdle(0);
  }

  getWorldPos() {
    return this.root.position.clone();
  }

  getHeadWorldPos() {
    const p = this.root.position.clone();
    p.y += this.mount ? 2.88 : 2.3;
    return p;
  }

  getClipDuration(preferredNames) {
    const found = this._getClip(preferredNames);
    return found ? found.clip.duration : 0.8;
  }

  syncToGrid(snapRotation = false) {
    const xz = axialToWorldXZ(this.unit.q, this.unit.r);
    const y = this.terrain.getHeight(xz.x, xz.z);
    this.root.position.set(xz.x, y, xz.z);
    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);
    if (snapRotation) {
      if (this.unit.id === 'achen') this.root.rotation.y = Math.PI * 0.34;
      else if (this.unit.id === 'ryan') this.root.rotation.y = Math.PI * 0.16;
      else if (this.unit.id === 'aileen') this.root.rotation.y = Math.PI * 0.32;
      else this.root.rotation.y = -Math.PI * 0.38;
    }
  }

  setSelectedHighlight(isSelected) {
    this.baseRing.material.color.setHex(
      isSelected ? 0xe5b857 : (this.unit.team === 'player' ? 0x2563eb : 0xb91c1c)
    );
    this.baseRing.material.opacity = isSelected ? 0.92 : 0.52;
    const sc = isSelected ? 1.14 : 1.0;
    this.baseRing.scale.set(sc, sc, sc);
  }

  _setMountState(mode, speed = 1.4, audio = null) {
    if (!this.mount || !this.mount.mixer) return;
    this.hoofAudio = (mode === 'gallop') ? audio : null;
    const targetName = mode === 'gallop' ? 'Horse_Gallop' : (mode === 'rear' ? 'Horse_Rear' : 'Horse_Idle');
    const nextAction = this.mount.actions.get(targetName) || this.mount.actions.values().next().value;
    if (!nextAction) return;

    if (this.mount.activeAction !== nextAction) {
      nextAction.reset();
      nextAction.setLoop(mode === 'rear' ? THREE.LoopOnce : THREE.LoopRepeat, mode === 'rear' ? 1 : Infinity);
      nextAction.clampWhenFinished = false;
      nextAction.setEffectiveWeight(1);
      nextAction.play();
      if (this.mount.activeAction) {
        this.mount.activeAction.crossFadeTo(nextAction, 0.14, false);
      }
      this.mount.activeAction = nextAction;
      this.mount.activeClipName = targetName;
      this.mount.clipDur = nextAction.getClip().duration || 0.8;
      this.lastHoofPhase = 0;
    }
    nextAction.paused = false;
    nextAction.setEffectiveTimeScale(mode === 'idle' ? 0.9 : speed);
  }

  _setMountGallop(active, speed = 1.4, audio = null) {
    this._setMountState(active ? 'gallop' : 'idle', speed, audio);
  }

  _getClip(preferredNames) {
    for (const name of preferredNames) {
      if (this.clips.has(name)) return { name, clip: this.clips.get(name) };
    }
    const first = this.clips.entries().next().value;
    return first ? { name: first[0], clip: first[1] } : null;
  }

  playLoop(preferredNames, fade = 0.16, speed = 1.0) {
    if (this.dead) return;
    const found = this._getClip(preferredNames);
    if (!found) return;
    if (this.currentClipName === found.name && this.currentAction) {
      this.currentAction.setEffectiveTimeScale(speed);
      return;
    }
    const next = this.mixer.clipAction(found.clip);
    next.reset();
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
    next.setEffectiveTimeScale(speed);
    next.setEffectiveWeight(1);
    next.play();
    if (this.currentAction && this.currentAction !== next) {
      this.currentAction.crossFadeTo(next, fade, false);
    }
    this.currentAction = next;
    this.currentClipName = found.name;
  }

  setBowDrawState(mode) {
    if (!this.bowRig) return;
    if (mode === 'idle') {
      this.bowRig.aiming = false;
      this.bowRig.drawZ = 0.08;
      if (this.bowRig.nockedArrow) this.bowRig.nockedArrow.visible = false;
    } else if (mode === 'nocked') {
      this.bowRig.aiming = true;
      this.bowRig.drawZ = 0.08;
      if (this.bowRig.nockedArrow) {
        this.bowRig.nockedArrow.visible = true;
        this.bowRig.nockedArrow.position.z = 0.08;
      }
    } else if (mode === 'drawn') {
      this.bowRig.aiming = true;
      this.bowRig.drawZ = -0.22;
      if (this.bowRig.nockedArrow) this.bowRig.nockedArrow.visible = true;
    } else if (mode === 'released') {
      this.bowRig.aiming = true;
      if (this.bowRig.nockedArrow) this.bowRig.nockedArrow.visible = false;
    }
  }

  getProjectileOriginWorldPos() {
    this.root.updateMatrixWorld(true);
    const out = new THREE.Vector3();
    if (this.bowRig && this.bowRig.muzzle) {
      this.bowRig.muzzle.getWorldPosition(out);
      return out;
    }
    if (this.muzzleNode) {
      this.muzzleNode.getWorldPosition(out);
      // Offset slightly forward along character facing so bolt/spell exits weapon tip cleanly
      const fwd = new THREE.Vector3(Math.sin(this.root.rotation.y), 0, Math.cos(this.root.rotation.y));
      out.addScaledVector(fwd, 0.32);
      out.y += 0.14;
      return out;
    }
    return this.getWorldPos().add(new THREE.Vector3(0, 1.32, 0));
  }

  flashHit(hexColor = 0xfff4d2, durationSec = 0.11) {
    this.hitFlashTimer = durationSec;
    for (const entry of this.hitFlashMats) {
      entry.mat.emissive.setHex(hexColor);
      entry.mat.emissiveIntensity = 0.85;
    }
  }

  playIdle(fade = 0.18) {
    if (this.dead) return;
    this._setMountGallop(false);
    this.setBowDrawState('idle');
    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);
    if (this.mount) {
      this.playLoop(['Sit_Chair_Idle', 'Idle'], fade, 0.85);
    } else if (this.unit.id === 'ryan' && this.unit.fortifyActive) {
      this.playLoop(['Blocking', 'Block', 'Idle'], fade, 1.0);
    } else if (this.unit.team === 'enemy') {
      this.playLoop(['Idle_Combat', 'Idle'], fade, 1.0);
    } else {
      this.playLoop(['Idle'], fade, 1.0);
    }
  }

  /**
   * Frame-exact animation playback driven inside update(dt, globalTimeScale)!
   * Guarantees swing whooshes, weapon impacts, and hit cries fire on the EXACT skeletal frame (even during slow-mo!).
   */
  playOnce(preferredNames, {
    fade = 0.08,
    speed = 1.0,
    clamp = false,
    swingRatio = null,
    onSwingFrame = null,
    hitRatio = null,
    onHitFrame = null,
    lungeDist = 0,
    events = []
  } = {}) {
    return new Promise((resolve) => {
      const found = this._getClip(preferredNames);
      if (!found) {
        if (onSwingFrame) onSwingFrame();
        if (onHitFrame) onHitFrame();
        for (const ev of events) ev.fn();
        resolve();
        return;
      }

      const next = this.mixer.clipAction(found.clip);
      next.reset();
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = clamp;
      next.setEffectiveTimeScale(speed);
      next.setEffectiveWeight(1);
      next.play();
      if (this.currentAction && this.currentAction !== next) {
        this.currentAction.crossFadeTo(next, fade, false);
      }
      this.currentAction = next;
      this.currentClipName = found.name;

      const evList = events.map((e) => ({ ratio: e.ratio, fn: e.fn, fired: false }));
      if (onSwingFrame && swingRatio !== null) evList.push({ ratio: swingRatio, fn: onSwingFrame, fired: false });
      if (onHitFrame && hitRatio !== null) evList.push({ ratio: hitRatio, fn: onHitFrame, fired: false });
      evList.sort((a, b) => a.ratio - b.ratio);

      const dur = found.clip.duration;
      this.activeClipTracker = {
        action: next,
        duration: dur,
        events: evList,
        lungeDist,
        peakRatio: hitRatio !== null ? hitRatio : 0.44
      };

      const onFinished = (ev) => {
        if (ev.action !== next) return;
        this.mixer.removeEventListener('finished', onFinished);
        if (this.activeClipTracker && this.activeClipTracker.action === next) {
          for (const item of this.activeClipTracker.events) {
            if (!item.fired) {
              item.fired = true;
              item.fn();
            }
          }
          this.activeClipTracker = null;
        }
        if (lungeDist > 0) {
          this.bodyGroup.position.z = 0;
          this.bodyGroup.rotation.x = 0;
        }
        resolve();
      };
      this.mixer.addEventListener('finished', onFinished);
    });
  }

  turnToWorldPos(targetX, targetZ, durationMs = 150) {
    return new Promise((resolve) => {
      const dx = targetX - this.root.position.x;
      const dz = targetZ - this.root.position.z;
      if (Math.hypot(dx, dz) < 0.05) { resolve(); return; }
      const targetYaw = Math.atan2(dx, dz);
      const startYaw = this.root.rotation.y;
      const diff = shortestAngleDiff(startYaw, targetYaw);
      if (Math.abs(diff) < 0.04) { this.root.rotation.y = targetYaw; resolve(); return; }

      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / durationMs);
        const ease = p * (2 - p);
        this.root.rotation.y = startYaw + diff * ease;
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  // Smooth ground locomotion with stride-synced footsteps / gallop hooves!
  async moveToWorldXZ(destX, destZ, { durationMs = 230, runClip = false, audio = null } = {}) {
    const startX = this.root.position.x;
    const startZ = this.root.position.z;
    const dist = Math.hypot(destX - startX, destZ - startZ);
    if (dist < 0.06) return;

    if (this.mount) {
      this._setMountGallop(true, runClip ? 2.0 : 1.45, audio);
      this.playLoop(['Sit_Chair_Idle'], 0.08, 1.0);
    } else {
      const clips = runClip ? ['Running_A', 'Walking_A'] : ['Walking_A', 'Walking_B'];
      this.playLoop(clips, 0.08, runClip ? 1.32 : 1.18);
    }

    let prevX = startX, prevZ = startZ;
    let distSinceStep = 0.52; // Fire first footplant cleanly early in the step

    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / Math.max(85, durationMs));
        const ease = p * (2 - p);
        const x = startX + (destX - startX) * ease;
        const z = startZ + (destZ - startZ) * ease;
        this.root.position.set(x, this.terrain.getHeight(x, z), z);

        if (!this.mount && audio) {
          distSinceStep += Math.hypot(x - prevX, z - prevZ);
          if (distSinceStep >= (runClip ? 0.82 : 0.94)) {
            distSinceStep = 0;
            audio.playFootstep(this.unit.unitClass, { heavyBoost: runClip ? 1.15 : 0.95 });
          }
        }
        prevX = x;
        prevZ = z;
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });

    if (this.mount) this._setMountGallop(false);
  }

  // Physically close the gap into true weapon contact distance before striking!
  async approachForMelee(targetActor, audio, { contactDist = null, charge = false } = {}) {
    const dist = contactDist !== null ? contactDist : (this.mount ? 1.48 : 1.12);
    const from = this.getWorldPos();
    const to = targetActor.getWorldPos();
    const dx = to.x - from.x, dz = to.z - from.z;
    const fullDist = Math.hypot(dx, dz);
    await this.turnToWorldPos(to.x, to.z, 120);
    if (fullDist <= dist + 0.08) return;

    const ratio = (fullDist - dist) / fullDist;
    const stopX = from.x + dx * ratio;
    const stopZ = from.z + dz * ratio;
    await this.moveToWorldXZ(stopX, stopZ, { durationMs: charge ? 235 : 200, runClip: true, audio });
  }

  // Cleanly return to logical hex center after melee strike
  async returnToOwnHex(audio = null) {
    const home = axialToWorldXZ(this.unit.q, this.unit.r);
    const dist = Math.hypot(home.x - this.root.position.x, home.z - this.root.position.z);
    if (dist > 0.08) {
      await this.moveToWorldXZ(home.x, home.z, { durationMs: 210, runClip: false, audio });
    }
    this.syncToGrid(false);
    this.playIdle(0.16);
  }

  async walkPath(hexPath, audio, cameraCtrl, onStep = null) {
    if (!hexPath || hexPath.length < 2) return false;
    if (this.mount) {
      this._setMountGallop(true, 1.55, audio);
      this.playLoop(['Sit_Chair_Idle'], 0.1, 1.0);
    } else {
      const walkClips = this.unit.unitClass === 'shieldbearer' ? ['Walking_B', 'Walking_A'] : ['Walking_A', 'Walking_B'];
      this.playLoop(walkClips, 0.12, 1.2);
    }

    const speed = this.mount ? 4.55 : 3.55;
    let distSinceStep = 0.55; // First crisp footplant happens right as stride lands
    let interrupted = false;

    for (let i = 1; i < hexPath.length; i++) {
      const nextHex = hexPath[i];
      const dstXZ = axialToWorldXZ(nextHex.q, nextHex.r);
      const startX = this.root.position.x;
      const startZ = this.root.position.z;
      const segDist = Math.hypot(dstXZ.x - startX, dstXZ.z - startZ);
      const segDur = (segDist / speed) * 1000;

      await this.turnToWorldPos(dstXZ.x, dstXZ.z, 110);

      let prevX = startX, prevZ = startZ;
      await new Promise((resolve) => {
        const t0 = performance.now();
        const tick = (now) => {
          const p = Math.min(1, (now - t0) / Math.max(95, segDur));
          const x = startX + (dstXZ.x - startX) * p;
          const z = startZ + (dstXZ.z - startZ) * p;
          this.root.position.set(x, this.terrain.getHeight(x, z), z);
          if (cameraCtrl) cameraCtrl.focusAction(this.root.position, 1.46);

          // Infantry footsteps strictly locked to physical stride distance!
          // (Cavalry hooves are driven directly by mount gallop cycle inside update()!)
          if (!this.mount && audio) {
            distSinceStep += Math.hypot(x - prevX, z - prevZ);
            if (distSinceStep >= 0.96) {
              distSinceStep = 0;
              audio.playFootstep(this.unit.unitClass);
            }
          }
          prevX = x;
          prevZ = z;

          if (p < 1) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });

      this.unit.q = nextHex.q;
      this.unit.r = nextHex.r;

      // Support real-time mid-stride interruption (e.g. Aileen Overwatch intercept!)
      if (onStep) {
        const stopNow = await onStep(nextHex, i);
        if (stopNow) {
          interrupted = true;
          break;
        }
      }
    }

    if (!this.dead) this.playIdle(0.18);
    return interrupted;
  }

  async leapToHex(destHex, arcHeight = 2.6, clipNames = ['Jump_Full_Long', 'Jump_Full_Short'], durationMs = 540, audio = null) {
    const startPos = this.root.position.clone();
    const dstXZ = axialToWorldXZ(destHex.q, destHex.r);
    const endY = this.terrain.getHeight(dstXZ.x, dstXZ.z);
    const isRebound = clipNames[0] === 'Dodge_Backward';
    if (!isRebound) {
      await this.turnToWorldPos(dstXZ.x, dstXZ.z, 95);
    }
    if (this.mount) {
      this._setMountState('rear', 1.35, null); // Heroic warhorse rear & leap over obstacle!
      if (audio) audio.playSfx('horse_hoof_1', { volume: 0.72, playbackRate: 1.08 });
    }
    const animPromise = this.mount ? Promise.resolve() : this.playOnce(clipNames, { fade: 0.08, speed: 1.25 });

    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / durationMs);
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const x = startPos.x + (dstXZ.x - startPos.x) * ease;
        const z = startPos.z + (dstXZ.z - startPos.z) * ease;
        const groundY = startPos.y + (endY - startPos.y) * ease;
        const arcY = Math.sin(p * Math.PI) * arcHeight;
        this.root.position.set(x, groundY + arcY, z);
        if (this.mount) {
          this.bodyGroup.rotation.x = isRebound ? -(p - 0.5) * 0.36 : (p - 0.5) * 0.44;
        }
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });

    this.bodyGroup.rotation.x = 0;
    this.unit.q = destHex.q;
    this.unit.r = destHex.r;
    this.syncToGrid(false);
    if (this.mount && audio) {
      // Crisp double-hoof landing thud on exact touchdown!
      audio.playSfx('horse_hoof_2', { volume: 0.85, playbackRate: 0.88 });
      audio.playSfx('horse_hoof_3', { volume: 0.70, playbackRate: 0.94, delaySec: 0.06 });
    }
    await animPromise;
    this.playIdle(0.16);
  }

  /**
   * Slow-motion-aware airborne knockback flight!
   * Integrates elapsed time using `dt * globalTimeScale` inside update(), so the enemy's launched arc,
   * backward airborne tumble tilt, and hit reaction slow down seamlessly with the skeletal animations!
   */
  flyLaunchTo(destWorldPos, {
    arcHeight = 1.2,
    tiltBackRad = -0.95,
    simDurationSec = 0.25,
    faceFromPos = null,
    onProgress = null
  } = {}) {
    if (faceFromPos) {
      // Keep body facing toward attacker as it flies backward!
      const dx = faceFromPos.x - this.root.position.x;
      const dz = faceFromPos.z - this.root.position.z;
      if (Math.hypot(dx, dz) > 0.05) this.root.rotation.y = Math.atan2(dx, dz);
    }
    const startPos = this.root.position.clone();
    const endPos = destWorldPos.clone();
    endPos.y = this.terrain.getHeight(endPos.x, endPos.z);

    // Play hit reaction flinch during airborne flight
    this.playOnce(['Hit_A', 'Hit_B'], { fade: 0.05, speed: 0.85 });

    return new Promise((resolve) => {
      this.activeFlight = {
        startPos,
        endPos,
        arcHeight,
        tiltBackRad,
        elapsed: 0,
        duration: Math.max(0.08, simDurationSec),
        onProgress,
        resolve
      };
    });
  }

  async slideKnockbackTo(destHex, bounceOnly = false) {
    const startPos = this.root.position.clone();
    const dstXZ = axialToWorldXZ(destHex.q, destHex.r);
    const dur = 240;

    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const factor = bounceOnly ? Math.sin(p * Math.PI) * 0.56 : p * (2 - p);
        const x = startPos.x + (dstXZ.x - startPos.x) * factor;
        const z = startPos.z + (dstXZ.z - startPos.z) * factor;
        const y = this.terrain.getHeight(x, z) + Math.sin(p * Math.PI) * 0.32;
        this.root.position.set(x, y, z);
        this.bodyGroup.rotation.x = -Math.sin(p * Math.PI) * 0.42;
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });

    this.bodyGroup.rotation.x = 0;
    if (!bounceOnly) {
      this.unit.q = destHex.q;
      this.unit.r = destHex.r;
    }
    this.syncToGrid(false);
  }

  // Set flanked cornered vigilance posture for enemies surrounded 180° by heroes
  setFlankedState(isFlanked) {
    if (this.unit.team !== 'enemy' || this.dead) {
      this.flankedState.active = false;
      return;
    }
    const changed = this.flankedState.active !== Boolean(isFlanked);
    this.flankedState.active = Boolean(isFlanked);
    if (changed && !this.flankedState.active && !this.slowMoOpening && !this.activeFlight) {
      this.bodyGroup.position.set(0, 0, 0);
      this.bodyGroup.rotation.set(0, 0, 0);
    }
    if (this.baseRing && !this.dead) {
      this.baseRing.material.color.setHex(this.flankedState.active ? 0xf59e0b : 0xb91c1c);
      this.baseRing.material.opacity = this.flankedState.active ? 0.88 : 0.56;
    }
  }

  _buildBackWeakpointMarker() {
    const grp = new THREE.Group();
    // Glowing outer crimson-gold target ring + inner crosshair diamond floating behind the enemy's exposed spine!
    const outer = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.42, 24),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false })
    );
    const inner = new THREE.Mesh(
      new THREE.RingGeometry(0.14, 0.21, 4),
      new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.96, side: THREE.DoubleSide, depthWrite: false })
    );
    grp.add(outer, inner);
    grp.position.set(0, 1.08, -0.62); // Strictly behind the enemy's back (since enemy faces +Z toward frontal attacker!)
    grp.renderOrder = 16;
    return grp;
  }

  // Start a dramatic slow-motion-stretched Block or Hit stagger posture leaving the back wide open!
  playSlowMoOpening(attackerPos = null) {
    if (this.dead) return;
    // Turn enemy toward the frontal attacker so its unprotected back faces the rear ally 180°!
    if (attackerPos) {
      const dx = attackerPos.x - this.root.position.x;
      const dz = attackerPos.z - this.root.position.z;
      if (Math.hypot(dx, dz) > 0.05) this.root.rotation.y = Math.atan2(dx, dz);
    }
    const isShielded = this.unit.unitClass === 'enemy_shield';
    const clips = isShielded ? ['Block_Hit', 'Block', 'Hit_A'] : ['Hit_A', 'Hit_B'];
    // Play with clamp=true so the skeletal animation freezes smoothly in the staggered/bracing end frame!
    this.playOnce(clips, { fade: 0.04, speed: 0.65, clamp: true });

    // Dramatic procedural body stagger so silhouette reads unmistakably from 40° tactical camera!
    this.slowMoOpening = {
      stance: isShielded ? 'block' : 'hit',
      elapsed: 0,
      targetPitch: isShielded ? -0.34 : -0.52, // Steep backward recoil exposing back!
      targetRoll:  isShielded ?  0.22 : -0.24, // Off-balance shoulder tilt
      targetTwist: isShielded ?  0.38 : -0.34, // Twisted torso opening spine toward rear ally
      targetDrop:  isShielded ? -0.14 : -0.17, // Buckled knees crouch
      targetPush:  isShielded ? -0.24 : -0.30  // Pushed back slightly away from frontal impact
    };

    if (!this.weakpointMarker) {
      this.weakpointMarker = this._buildBackWeakpointMarker();
      this.root.add(this.weakpointMarker);
    }
    this.weakpointMarker.visible = true;
    return isShielded ? 'block' : 'hit';
  }

  clearSlowMoOpening() {
    this.slowMoOpening = null;
    if (this.weakpointMarker) {
      this.weakpointMarker.visible = false;
    }
    if (!this.dead) {
      this.bodyGroup.position.set(0, 0, 0);
      this.bodyGroup.rotation.set(0, 0, 0);
    }
  }

  async playHitReaction(isLethal, attackerPos = null) {
    // Physical directional stagger recoil away from attacker!
    let recoilPromise = Promise.resolve();
    if (attackerPos && !isLethal) {
      const origin = this.root.position.clone();
      const awayX = origin.x - attackerPos.x, awayZ = origin.z - attackerPos.z;
      const len = Math.max(0.01, Math.hypot(awayX, awayZ));
      const rx = (awayX / len) * 0.30, rz = (awayZ / len) * 0.30;
      recoilPromise = new Promise((resolve) => {
        const t0 = performance.now();
        const tick = (now) => {
          const p = Math.min(1, (now - t0) / 210);
          const s = Math.sin(p * Math.PI);
          const x = origin.x + rx * s, z = origin.z + rz * s;
          this.root.position.set(x, this.terrain.getHeight(x, z), z);
          this.bodyGroup.rotation.x = -s * 0.22;
          if (p < 1) requestAnimationFrame(tick);
          else {
            this.root.position.copy(origin);
            this.bodyGroup.rotation.x = 0;
            resolve();
          }
        };
        requestAnimationFrame(tick);
      });
    }

    if (isLethal) {
      this.dead = true;
      this.flankedState.active = false;
      this.clearSlowMoOpening();
      this.baseRing.visible = false;
      this._setMountGallop(false);
      this.bodyGroup.rotation.set(0, 0, 0);
      await this.playOnce(['Death_A', 'Death_B'], { fade: 0.06, speed: 1.0, clamp: true });
    } else {
      this.clearSlowMoOpening();
      const hitClips = (this.unit.id === 'ryan' && this.unit.fortifyActive)
        ? ['Block_Hit', 'Hit_A']
        : ['Hit_A', 'Hit_B'];
      await Promise.all([recoilPromise, this.playOnce(hitClips, { fade: 0.05, speed: 1.15 })]);
      this.playIdle(0.16);
    }
  }

  update(dt, globalTimeScale = 1.0) {
    const scaled = dt * this.timeScale * globalTimeScale;
    this.mixer.update(scaled);

    // 1. Frame-accurate animation event & attack lunge evaluator!
    if (this.activeClipTracker) {
      const tr = this.activeClipTracker;
      const t = tr.action.time;
      const ratio = tr.duration > 0 ? Math.min(1, t / tr.duration) : 1;

      // Subtle forward body lunge peaking right at impact frame for weighty melee strikes!
      if (tr.lungeDist > 0) {
        const pk = tr.peakRatio;
        let lungeFactor = 0;
        if (ratio < pk) {
          const u = Math.max(0, (ratio - 0.14) / Math.max(0.05, pk - 0.14));
          lungeFactor = u * u;
        } else {
          const u = Math.min(1, (ratio - pk) / Math.max(0.08, 0.85 - pk));
          lungeFactor = Math.max(0, 1 - u);
        }
        this.bodyGroup.position.z = tr.lungeDist * lungeFactor;
        this.bodyGroup.rotation.x = lungeFactor * (this.mount ? 0.11 : 0.08);
      }

      for (const item of tr.events) {
        if (!item.fired && ratio >= item.ratio) {
          item.fired = true;
          item.fn();
        }
      }
    }

    // 2. Slow-motion-aware airborne knockback flight integrator!
    if (this.activeFlight) {
      const fl = this.activeFlight;
      fl.elapsed += dt * globalTimeScale;
      const p = Math.min(1, fl.elapsed / fl.duration);
      const x = fl.startPos.x + (fl.endPos.x - fl.startPos.x) * p;
      const z = fl.startPos.z + (fl.endPos.z - fl.startPos.z) * p;
      const groundY = this.terrain.getHeight(x, z);
      const liftY = Math.sin(p * Math.PI) * fl.arcHeight;
      this.root.position.set(x, groundY + liftY, z);
      // Dynamic mid-air knockback tumble posture!
      this.bodyGroup.rotation.x = Math.sin(p * Math.PI) * fl.tiltBackRad;
      if (fl.onProgress) fl.onProgress(p);

      if (p >= 1) {
        this.root.position.set(fl.endPos.x, this.terrain.getHeight(fl.endPos.x, fl.endPos.z), fl.endPos.z);
        this.bodyGroup.rotation.x = 0;
        const done = fl.resolve;
        this.activeFlight = null;
        done();
      }
    }

    // 3. Rigged Warhorse skeletal animation & exact gallop hoof-cycle audio sync!
    if (this.mount && this.mount.mixer) {
      this.mount.mixer.update(scaled);
      const act = this.mount.activeAction;
      if (act && this.mount.activeClipName === 'Horse_Gallop' && this.hoofAudio && this.mount.clipDur > 0) {
        const curPhase = (act.time % this.mount.clipDur) / this.mount.clipDur;
        const prev = this.lastHoofPhase;
        const marks = [0.14, 0.42, 0.74];
        for (const m of marks) {
          const crossed = (prev <= curPhase)
            ? (prev < m && curPhase >= m)
            : (prev < m || curPhase >= m);
          if (crossed) {
            this.hoofAudio.playFootstep('cavalry');
          }
        }
        this.lastHoofPhase = curPhase;
      }
    }

    // 4. Smoothly blend Ranger Longbow orientation between Idle carry & Aiming vertical draw!
    if (this.bowRig) {
      const targetQ = this.bowRig.aiming ? this.bowRig.aimQuat : this.bowRig.idleQuat;
      const blend = 1 - Math.exp(-dt * 16);
      this.bowRig.node.quaternion.slerp(targetQ, blend);
      if (this.bowRig.nockedArrow && this.bowRig.nockedArrow.visible) {
        this.bowRig.nockedArrow.position.z += (this.bowRig.drawZ - this.bowRig.nockedArrow.position.z) * Math.min(1, dt * 14);
      }
    }

    // 5. Crisp Hit-Flash emissive decay!
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      if (this.hitFlashTimer <= 0) {
        for (const entry of this.hitFlashMats) {
          entry.mat.emissive.copy(entry.baseEmissive);
          entry.mat.emissiveIntensity = entry.baseIntensity;
        }
      }
    }

    // 6. Dramatic Slow-Mo Exposed Stagger / Guard-Break Posture OR Cornered Flanked Vigilance Posture!
    if (this.slowMoOpening && !this.dead && !this.activeFlight) {
      const sm = this.slowMoOpening;
      sm.elapsed += dt;
      // Fast snap into recoil (first 0.14s), then slow-motion drift + subtle impact shudder!
      const snap = Math.min(1, sm.elapsed / 0.14);
      const ease = 1 - Math.pow(1 - snap, 3);
      const drift = Math.min(0.12, sm.elapsed * 0.055);
      const shudder = Math.sin(sm.elapsed * 26) * 0.018 * Math.max(0.25, 1 - sm.elapsed * 0.4);
      this.bodyGroup.rotation.x = (sm.targetPitch - drift * 0.45) * ease + shudder;
      this.bodyGroup.rotation.z = sm.targetRoll * ease + shudder * 0.6;
      this.bodyGroup.rotation.y = sm.targetTwist * ease;
      this.bodyGroup.position.y = sm.targetDrop * ease;
      this.bodyGroup.position.z = (sm.targetPush - drift) * ease;
      if (this.weakpointMarker) {
        this.weakpointMarker.rotation.z += dt * 3.8;
        const pulse = 0.92 + Math.sin(sm.elapsed * 14) * 0.14;
        this.weakpointMarker.scale.setScalar(pulse);
      }
    } else if (this.flankedState.active && !this.dead && !this.activeFlight && !this.activeClipTracker) {
      // Cornered 180° Flanked Idle Stance: defensive crouch + nervously glancing front-and-back!
      this.flankedState.phase += dt * 2.9;
      const ph = this.flankedState.phase;
      this.bodyGroup.position.y += (-0.075 - this.bodyGroup.position.y) * Math.min(1, dt * 10);
      this.bodyGroup.rotation.x += (0.14 - this.bodyGroup.rotation.x) * Math.min(1, dt * 10);
      this.bodyGroup.rotation.y = Math.sin(ph) * 0.30;
      this.bodyGroup.rotation.z = Math.sin(ph) * 0.06;
    }
  }
}

// ==================== ACTOR MANAGER & ASSET LOADER ====================
export class ActorManager3D {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    this.actors = new Map();
    this.loadedTemplates = new Map();
    this.particles = [];
    this.vfxEffects = [];
    this.loader = new GLTFLoader();
    this.globalTimeScale = 1.0;
  }

  async _loadGLTF(url) {
    if (this.loadedTemplates.has(url)) return this.loadedTemplates.get(url);
    const gltf = await new Promise((resolve, reject) => {
      this.loader.load(url, resolve, undefined, reject);
    });
    this.loadedTemplates.set(url, gltf);
    return gltf;
  }

  async preloadAssets() {
    const urls = [
      './assets/models/characters/Knight.glb',
      './assets/models/characters/warhorse_stylized.glb',
      './assets/models/characters/Rogue_Hooded.glb',
      './assets/models/characters/Skeleton_Warrior.glb',
      './assets/models/characters/Skeleton_Minion.glb',
      './assets/models/characters/Skeleton_Rogue.glb',
      './assets/models/characters/Skeleton_Mage.glb',
      './assets/models/weapons/war_lance.glb',
      './assets/models/weapons/ranger_longbow.glb',
      './assets/models/weapons/ranger_arrow.glb',
      './assets/models/weapons/quiver.gltf',
      './assets/models/weapons/arrow.gltf',
      './assets/models/weapons_skeleton/Skeleton_Shield_Large_A.gltf',
      './assets/models/weapons_skeleton/Skeleton_Blade.gltf',
      './assets/models/weapons_skeleton/Skeleton_Axe.gltf',
      './assets/models/weapons_skeleton/Skeleton_Crossbow.gltf',
      './assets/models/weapons_skeleton/Skeleton_Quiver.gltf',
      './assets/models/weapons_skeleton/Skeleton_Staff.gltf'
    ];
    await Promise.all(urls.map((u) => this._loadGLTF(u)));
  }

  _configureEquipment(unit, modelScene) {
    const hideNames = new Set();
    if (unit.unitClass === 'cavalry') {
      ['Knight_Helmet', '1H_Sword', '2H_Sword', '1H_Sword_Offhand', 'Badge_Shield', 'Rectangle_Shield', 'Round_Shield', 'Spike_Shield']
        .forEach(n => hideNames.add(n));
    } else if (unit.unitClass === 'shieldbearer') {
      ['2H_Sword', '1H_Sword_Offhand', 'Badge_Shield', 'Round_Shield', 'Spike_Shield']
        .forEach(n => hideNames.add(n));
    } else if (unit.unitClass === 'archer') {
      ['1H_Crossbow', '2H_Crossbow', 'Knife', 'Knife_Offhand', 'Throwable']
        .forEach(n => hideNames.add(n));
    }

    modelScene.traverse((obj) => {
      if (hideNames.has(obj.name)) obj.visible = false;
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (obj.material) {
          obj.material = obj.material.clone();
          if (unit.unitClass === 'cavalry' && obj.name === 'Knight_Cape') obj.material.color.setHex(0x1d4ed8);
          if (unit.unitClass === 'shieldbearer' && obj.name === 'Knight_Cape') obj.material.color.setHex(0xb45309);
        }
      }
    });

    const attachToBone = (boneName, gltfUrl, pos = [0, 0, 0], rot = [0, 0, 0], scale = 1.0) => {
      // Three.js GLTFLoader sanitizes dots (e.g. 'handslot.r' -> 'handslotr')! Check both names!
      const bone = modelScene.getObjectByName(boneName)
        || modelScene.getObjectByName(boneName.replace(/\./g, ''))
        || modelScene.getObjectByName(boneName.replace(/\./g, '_'));
      const tmpl = this.loadedTemplates.get(gltfUrl);
      if (!bone || !tmpl) {
        console.warn('[ActorManager3D] Bone or weapon missing:', boneName, gltfUrl, Boolean(bone), Boolean(tmpl));
        return;
      }
      const item = tmpl.scene.clone(true);
      item.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
      item.position.set(...pos);
      item.rotation.set(...rot);
      item.scale.setScalar(scale);
      bone.add(item);
    };

    let bowRig = null;
    let muzzleNode = null;

    if (unit.unitClass === 'cavalry') {
      // Attach Blender-sculpted medieval war lance + royal pennant cleanly along right-hand grip axis!
      attachToBone('handslot.r', './assets/models/weapons/war_lance.glb', [0, 0.04, 0], [-0.35, Math.PI, 0], 0.92);
    } else if (unit.unitClass === 'archer') {
      attachToBone('spine', './assets/models/weapons/quiver.gltf', [0.16, 0.36, -0.38], [0.12, 0, -0.34], 1.0);
      // Attach custom Blender-sculpted Ranger Recurve Longbow + Nocked Arrow to left hand bone!
      const bowBone = modelScene.getObjectByName('handslot.l') || modelScene.getObjectByName('handslotl');
      const bowTmpl = this.loadedTemplates.get('./assets/models/weapons/ranger_longbow.glb');
      const arrTmpl = this.loadedTemplates.get('./assets/models/weapons/ranger_arrow.glb');
      if (bowBone && bowTmpl) {
        const bowHolder = new THREE.Group();
        bowHolder.name = 'RangerBowHolder';
        const bowModel = bowTmpl.scene.clone(true);
        bowModel.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
        bowModel.scale.setScalar(0.76);
        bowModel.position.set(0, 0.08, 0);
        bowHolder.add(bowModel);

        const muzzle = bowModel.getObjectByName('bow_muzzle') || new THREE.Object3D();
        if (!muzzle.parent) {
          muzzle.position.set(0, 0.06, 0.20);
          bowModel.add(muzzle);
        }

        let nockedArrow = null;
        if (arrTmpl) {
          nockedArrow = arrTmpl.scene.clone(true);
          nockedArrow.traverse((c) => { if (c.isMesh) { c.castShadow = true; } });
          nockedArrow.scale.setScalar(1.12);
          nockedArrow.position.set(0.05, 0.06, 0.08);
          nockedArrow.visible = false;
          bowModel.add(nockedArrow);
        }

        // Exact bone-local orientation bases derived from Rogue_Hooded.glb rig:
        // Idle:   bow +X -> bone +Z (left), bow +Y -> bone +X (UP), bow +Z -> bone +Y (forward)
        // Aiming: bow +X -> bone +X,        bow +Y -> bone +Z (UP), bow +Z -> bone -Y (forward at target!)
        const idleMat = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(0, 0, 1),
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(0, 1, 0)
        );
        const aimMat = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(0, 0, 1),
          new THREE.Vector3(0, -1, 0)
        );
        const idleQuat = new THREE.Quaternion().setFromRotationMatrix(idleMat);
        const aimQuat = new THREE.Quaternion().setFromRotationMatrix(aimMat);
        bowHolder.quaternion.copy(idleQuat);
        bowBone.add(bowHolder);

        bowRig = { node: bowHolder, muzzle, nockedArrow, idleQuat, aimQuat, aiming: false, drawZ: 0.08 };
        muzzleNode = muzzle;
      }
    } else if (unit.unitClass === 'enemy_shield') {
      attachToBone('handslot.l', './assets/models/weapons_skeleton/Skeleton_Shield_Large_A.gltf', [0, 0, 0], [0, 0, 0], 1.2);
      attachToBone('handslot.r', './assets/models/weapons_skeleton/Skeleton_Blade.gltf', [0, 0, 0], [0, 0, 0], 1.15);
    } else if (unit.unitClass === 'enemy_axe') {
      attachToBone('handslot.r', './assets/models/weapons_skeleton/Skeleton_Axe.gltf', [0, 0, 0], [0, 0, 0], 1.25);
    } else if (unit.unitClass === 'enemy_archer') {
      attachToBone('handslot.r', './assets/models/weapons_skeleton/Skeleton_Crossbow.gltf', [0, 0, 0], [0, 0, 0], 1.15);
      attachToBone('spine', './assets/models/weapons_skeleton/Skeleton_Quiver.gltf', [0, 0.3, -0.26], [0.1, 0, -0.3], 1.0);
      muzzleNode = modelScene.getObjectByName('handslot.r') || modelScene.getObjectByName('handslotr');
    } else if (unit.unitClass === 'enemy_mage') {
      attachToBone('handslot.r', './assets/models/weapons_skeleton/Skeleton_Staff.gltf', [0, 0, 0], [0, 0, 0], 1.2);
      muzzleNode = modelScene.getObjectByName('handslot.r') || modelScene.getObjectByName('handslotr');
    }
    return { bowRig, muzzleNode };
  }

  spawnAll(units) {
    for (const a of this.actors.values()) this.scene.remove(a.root);
    this.actors.clear();

    const glbMap = {
      cavalry:      './assets/models/characters/Knight.glb',
      shieldbearer: './assets/models/characters/Knight.glb',
      archer:       './assets/models/characters/Rogue_Hooded.glb',
      enemy_shield: './assets/models/characters/Skeleton_Warrior.glb',
      enemy_axe:    './assets/models/characters/Skeleton_Minion.glb',
      enemy_archer: './assets/models/characters/Skeleton_Rogue.glb',
      enemy_mage:   './assets/models/characters/Skeleton_Mage.glb'
    };

    for (const u of units) {
      const tmpl = this.loadedTemplates.get(glbMap[u.unitClass]);
      const clonedModel = SkeletonUtils.clone(tmpl.scene);
      const equipMeta = this._configureEquipment(u, clonedModel);

      const root = new THREE.Group();
      root.name = `Actor_${u.id}`;
      root.userData.unitId = u.id;

      const bodyGroup = new THREE.Group();
      root.add(bodyGroup);

      let mountObj = null;

      if (u.unitClass === 'cavalry') {
        // Unified KayKit-style rigged Royal Armored Warhorse (matching Achen's silver plate, royal blue & antique gold!)
        const horseTmpl = this.loadedTemplates.get('./assets/models/characters/warhorse_stylized.glb');
        const horseScene = SkeletonUtils.clone(horseTmpl.scene);
        horseScene.scale.setScalar(0.90);
        horseScene.position.set(0, 0, 0.04);
        horseScene.traverse((c) => {
          if (c.isMesh) {
            c.castShadow = true;
            c.receiveShadow = true;
          }
        });
        bodyGroup.add(horseScene);

        // Seat Achen snugly inside the integrated leather high-cantle war saddle!
        clonedModel.scale.setScalar(0.78);
        clonedModel.position.set(0, 1.00, 0.02);
        bodyGroup.add(clonedModel);

        const hMixer = new THREE.AnimationMixer(horseScene);
        const hActions = new Map();
        for (const clip of horseTmpl.animations || []) {
          hActions.set(clip.name, hMixer.clipAction(clip));
        }
        const idleAct = hActions.get('Horse_Idle') || hActions.values().next().value || null;
        if (idleAct) {
          idleAct.play();
          idleAct.setEffectiveTimeScale(0.9);
        }
        mountObj = {
          mixer: hMixer,
          actions: hActions,
          activeAction: idleAct,
          activeClipName: idleAct ? 'Horse_Idle' : '',
          clipDur: idleAct ? (idleAct.getClip().duration || 1.0) : 1.0,
          group: bodyGroup
        };
      } else {
        clonedModel.scale.setScalar(0.88);
        bodyGroup.add(clonedModel);
      }

      const mixer = new THREE.AnimationMixer(clonedModel);
      const clipsMap = new Map();
      for (const clip of tmpl.animations) clipsMap.set(clip.name, clip);

      const actor = new Actor3D(u, root, bodyGroup, mixer, clipsMap, this.terrain, mountObj);
      actor.bowRig = equipMeta.bowRig;
      actor.muzzleNode = equipMeta.muzzleNode;
      this.scene.add(root);
      this.actors.set(u.id, actor);
    }
  }

  getActor(unitId) {
    return this.actors.get(unitId);
  }

  async launchProjectile(fromActor, toActor, { isMagic = false, durationMs = null, isSnipe = false } = {}) {
    // Spawn strictly at the bow arrow-rest / weapon muzzle in world space (ZERO floating mid-air pop!)
    const start = fromActor.getProjectileOriginWorldPos();
    const end = toActor.getWorldPos().add(new THREE.Vector3(0, toActor.mount ? 1.55 : 1.12, 0));
    const flightDist = Math.max(1.5, start.distanceTo(end));

    // Crisp, fast, taut archery trajectory (flat realistic drop instead of stone lobbing!)
    const effectiveDur = durationMs !== null
      ? durationMs
      : Math.round(THREE.MathUtils.clamp(flightDist * (isMagic ? 34 : 24), 150, 290));
    const arcHeight = isMagic
      ? Math.min(0.42, flightDist * 0.045)
      : Math.min(0.24, flightDist * (isSnipe ? 0.018 : 0.026));

    const projRoot = new THREE.Group();
    if (isMagic) {
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xc084fc })
      );
      const halo = new THREE.Mesh(
        new THREE.ConeGeometry(0.16, 0.95, 10),
        new THREE.MeshBasicMaterial({ color: 0xa855f7, transparent: true, opacity: 0.52, depthWrite: false })
      );
      halo.rotation.x = Math.PI / 2;
      halo.position.z = -0.45;
      projRoot.add(orb, halo);
    } else {
      // Custom Blender +Z-forward Ranger Arrow (steel arrowhead strictly along +Z!)
      const arrowTmpl = this.loadedTemplates.get('./assets/models/weapons/ranger_arrow.glb');
      const arrowMesh = arrowTmpl
        ? arrowTmpl.scene.clone(true)
        : new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.95), new THREE.MeshStandardMaterial({ color: 0xfde68a }));
      arrowMesh.scale.setScalar(isSnipe ? 1.32 : 1.18);
      projRoot.add(arrowMesh);

      // Sleek aerodynamic wind-streak trail behind the arrow fletching!
      const trailGeo = new THREE.ConeGeometry(isSnipe ? 0.085 : 0.062, isSnipe ? 1.45 : 1.05, 8, 1, true);
      trailGeo.rotateX(Math.PI / 2); // Cone base at +Z, tip fading cleanly toward -Z tail
      const trailMat = new THREE.MeshBasicMaterial({
        color: isSnipe ? 0xfde047 : 0x86efac,
        transparent: true,
        opacity: isSnipe ? 0.62 : 0.45,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const trail = new THREE.Mesh(trailGeo, trailMat);
      trail.position.z = isSnipe ? -0.95 : -0.78;
      projRoot.add(trail);
    }

    const sampleAt = (t) => {
      const pos = start.clone().lerp(end, t);
      // Taut ballistic gravity parabola: 4*t*(1-t) peaks smoothly at midpoint with zero vertical kink!
      pos.y += 4 * t * (1 - t) * arcHeight;
      return pos;
    };

    projRoot.position.copy(start);
    projRoot.lookAt(sampleAt(0.06));
    this.scene.add(projRoot);

    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / effectiveDur);
        const cur = sampleAt(p);
        projRoot.position.copy(cur);
        // Aim arrowhead strictly tangent to instantaneous velocity vector!
        const ahead = sampleAt(Math.min(1.0, p + 0.035));
        if (ahead.distanceToSquared(cur) > 1e-6) {
          projRoot.lookAt(ahead);
        }
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    this.scene.remove(projRoot);
  }

  // Luminous curved 3D slash / cleave arc VFX (for Lance, Sword, Shield Crush, and 120° Sweep!)
  spawnSlashArc(worldPos, yawRad, { radius = 1.65, sweepRad = Math.PI * 0.65, color = 0xfef08a, durationSec = 0.24, yOffset = 1.15 } = {}) {
    const geo = new THREE.RingGeometry(radius * 0.62, radius, 24, 1, -sweepRad / 2, sweepRad);
    geo.rotateX(-Math.PI / 2);
    // Align ring's 0-angle (+X) to character forward (+Z) -> rotateY(-PI/2) + yawRad
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(worldPos.x, worldPos.y + yOffset, worldPos.z);
    mesh.rotation.y = yawRad - Math.PI / 2;
    mesh.scale.setScalar(0.55);
    mesh.renderOrder = 12;
    this.scene.add(mesh);
    this.vfxEffects.push({
      mesh,
      kind: 'slash',
      elapsed: 0,
      duration: durationSec,
      startScale: 0.55,
      endScale: 1.24,
      baseOpacity: 0.88
    });
  }

  // Expanding ground shockwave ring VFX (for Achen's Leap touchdown, Body Slam, Boulder Crash!)
  spawnShockwaveRing(worldPos, { maxRadius = 2.3, color = 0xf59e0b, durationSec = 0.38 } = {}) {
    const geo = new THREE.RingGeometry(0.68, 1.0, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(worldPos.x, this.terrain.getHeight(worldPos.x, worldPos.z) + 0.14, worldPos.z);
    mesh.scale.setScalar(0.28);
    mesh.renderOrder = 11;
    this.scene.add(mesh);
    this.vfxEffects.push({
      mesh,
      kind: 'ring',
      elapsed: 0,
      duration: durationSec,
      startScale: 0.28,
      endScale: maxRadius,
      baseOpacity: 0.84
    });
  }

  spawnArmorShards(worldPos, count = 12, colorHex = 0xf5cf7b) {
    for (let i = 0; i < count; i++) {
      const geo = new THREE.TetrahedronGeometry(0.11, 0);
      const mat = new THREE.MeshStandardMaterial({
        color: i % 2 === 0 ? colorHex : 0x94a3b8,
        metalness: 0.78,
        roughness: 0.26
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(worldPos.x, worldPos.y + 1.15, worldPos.z);
      m.castShadow = true;
      const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = 2.4 + Math.random() * 2.8;
      this.scene.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 2.8 + Math.random() * 2.6, Math.sin(ang) * spd),
        rot: new THREE.Vector3(Math.random() * 9, Math.random() * 9, Math.random() * 9),
        life: 0.72
      });
    }
  }

  update(dt) {
    for (const actor of this.actors.values()) actor.update(dt, this.globalTimeScale);
    const scaledDt = dt * this.globalTimeScale;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= scaledDt;
      p.vel.y -= 9.8 * scaledDt;
      p.mesh.position.addScaledVector(p.vel, scaledDt);
      p.mesh.rotation.x += p.rot.x * scaledDt;
      p.mesh.rotation.y += p.rot.y * scaledDt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        this.particles.splice(i, 1);
      }
    }
    for (let i = this.vfxEffects.length - 1; i >= 0; i--) {
      const fx = this.vfxEffects[i];
      fx.elapsed += Math.max(dt * 0.4, scaledDt);
      const p = Math.min(1, fx.elapsed / fx.duration);
      const ease = 1 - Math.pow(1 - p, 2.2);
      const sc = fx.startScale + (fx.endScale - fx.startScale) * ease;
      fx.mesh.scale.setScalar(sc);
      fx.mesh.material.opacity = fx.baseOpacity * (1 - p);
      if (fx.kind === 'slash') fx.mesh.rotation.y += dt * 2.8;
      if (p >= 1) {
        this.scene.remove(fx.mesh);
        fx.mesh.geometry.dispose();
        fx.mesh.material.dispose();
        this.vfxEffects.splice(i, 1);
      }
    }
  }
}
