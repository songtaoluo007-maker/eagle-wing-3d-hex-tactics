import * as THREE from 'three';

// Oblique Orthographic Tactical Camera (European War campaign view)
// Smoothly follows & zooms into walking/combat/slow-mo bond ultimates, then returns to overview.
export class TacticalCameraController {
  constructor(domElement) {
    this.domElement = domElement;
    this.frustumHeight = 15.6;
    const aspect = domElement.clientWidth / Math.max(1, domElement.clientHeight);
    this.camera = new THREE.OrthographicCamera(
      (-this.frustumHeight * aspect) / 2,
      (this.frustumHeight * aspect) / 2,
      this.frustumHeight / 2,
      -this.frustumHeight / 2,
      0.5,
      140
    );

    // Classic oblique elevated campaign offset (~40 deg elevation, warm 3/4 yaw)
    this.baseOffset = new THREE.Vector3(-4.2, 22.0, 22.8);
    this.defaultTarget = new THREE.Vector3(-0.3, 0.25, 0.35);

    this.currentTarget = this.defaultTarget.clone();
    this.desiredTarget = this.defaultTarget.clone();
    this.currentZoom = 0.94;
    this.desiredZoom = 0.94;
    this.userZoom = 0.94;
    this.userTargetOffset = new THREE.Vector3();
    this.currentYaw = 0;
    this.desiredYaw = 0;
    this.userYaw = 0;
    this.inActionShot = false;
    this.shakeAmount = 0;

    this._applyCamera();
    this._bindControls();
  }

  _bindControls() {
    let dragging = false;
    let lastX = 0, lastY = 0;

    this.domElement.addEventListener('wheel', (e) => {
      if (this.inActionShot) return;
      e.preventDefault();
      this.userZoom = THREE.MathUtils.clamp(this.userZoom * (e.deltaY > 0 ? 0.92 : 1.08), 0.78, 1.95);
      this.desiredZoom = this.userZoom;
    }, { passive: false });

    this.domElement.addEventListener('pointerdown', (e) => {
      if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging || this.inActionShot) return;
      const dx = (e.clientX - lastX) * 0.025 / this.currentZoom;
      const dy = (e.clientY - lastY) * 0.025 / this.currentZoom;
      lastX = e.clientX;
      lastY = e.clientY;
      this.userTargetOffset.x = THREE.MathUtils.clamp(this.userTargetOffset.x - dx, -7, 7);
      this.userTargetOffset.z = THREE.MathUtils.clamp(this.userTargetOffset.z - dy, -5, 5);
      this.desiredTarget.copy(this.defaultTarget).add(this.userTargetOffset);
    });

    window.addEventListener('pointerup', () => { dragging = false; });
  }

  resize(width, height) {
    const aspect = width / Math.max(1, height);
    this.camera.left = (-this.frustumHeight * aspect) / 2;
    this.camera.right = (this.frustumHeight * aspect) / 2;
    this.camera.top = this.frustumHeight / 2;
    this.camera.bottom = -this.frustumHeight / 2;
    this.camera.updateProjectionMatrix();
  }

  focusAction(worldPos, zoomLevel = 1.65) {
    this.inActionShot = true;
    this.desiredTarget.set(worldPos.x, worldPos.y + 0.5, worldPos.z);
    this.desiredZoom = zoomLevel;
  }

  rotateYaw(deltaRad) {
    if (this.inActionShot) return;
    this.userYaw = THREE.MathUtils.clamp(this.userYaw + deltaRad, -0.68, 0.68);
    this.desiredYaw = this.userYaw;
  }

  returnToTacticalView() {
    this.inActionShot = false;
    this.desiredTarget.copy(this.defaultTarget).add(this.userTargetOffset);
    this.desiredZoom = this.userZoom;
    this.desiredYaw = this.userYaw;
  }

  resetView() {
    this.inActionShot = false;
    this.userZoom = 0.94;
    this.userYaw = 0;
    this.userTargetOffset.set(0, 0, 0);
    this.desiredTarget.copy(this.defaultTarget);
    this.desiredZoom = this.userZoom;
    this.desiredYaw = 0;
  }

  addShake(intensity = 0.22) {
    this.shakeAmount = Math.max(this.shakeAmount, intensity);
  }

  update(dt) {
    const smooth = 1 - Math.exp(-dt * (this.inActionShot ? 5.5 : 4.2));
    this.currentTarget.lerp(this.desiredTarget, smooth);
    this.currentZoom += (this.desiredZoom - this.currentZoom) * smooth;
    this.currentYaw += (this.desiredYaw - this.currentYaw) * smooth;
    if (this.shakeAmount > 0.002) {
      this.shakeAmount *= Math.exp(-dt * 14);
    } else {
      this.shakeAmount = 0;
    }
    this._applyCamera();
  }

  _applyCamera() {
    const sx = (Math.random() - 0.5) * this.shakeAmount;
    const sy = (Math.random() - 0.5) * this.shakeAmount;
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);
    const ox = this.baseOffset.x * cosY - this.baseOffset.z * sinY;
    const oz = this.baseOffset.x * sinY + this.baseOffset.z * cosY;
    this.camera.position.set(
      this.currentTarget.x + ox + sx,
      this.currentTarget.y + this.baseOffset.y + sy,
      this.currentTarget.z + oz
    );
    this.camera.lookAt(this.currentTarget);
    this.camera.zoom = this.currentZoom;
    this.camera.updateProjectionMatrix();
  }

  projectToScreen(worldPos) {
    const v = worldPos.clone().project(this.camera);
    const rect = this.domElement.getBoundingClientRect();
    return {
      x: ((v.x + 1) * 0.5) * rect.width,
      y: ((-v.y + 1) * 0.5) * rect.height
    };
  }
}
