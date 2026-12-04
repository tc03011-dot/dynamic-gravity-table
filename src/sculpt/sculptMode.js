import {
  AmbientLight, Box3, Color, DirectionalLight, Group, MathUtils,
  OrthographicCamera, Scene, Vector3, WebGLRenderer,
} from 'three'
import { orientationQuaternion, tiltInput } from '../controls/mobileGravity.js'
import { openMicrophone } from '../controls/microphoneInput.js'
import { createProfileCup } from '../objects/createProfileCup.js'
import { createDents, createBlowInput, growInflation, createFlickInput, stepScreenMotion } from './sculptShape.js'

const CUP_HEIGHT = 0.15
const VIEW_TILT = 0.20
const SCREEN_NORMAL = new Vector3(0, 0, 1)

async function requestSensor(Sensor) {
  if (!isSecureContext || !Sensor) return false
  try {
    return typeof Sensor.requestPermission !== 'function' || await Sensor.requestPermission() === 'granted'
  } catch {
    return false
  }
}

export function mountSculptMode(app) {
  document.documentElement.lang = 'ko'
  document.title = '조형 모드 · Dynamic Gravity Table'
  const header = document.createElement('header')
  header.className = 'sculpt-header'
  const title = document.createElement('h1')
  title.textContent = '조형 모드'
  const back = document.createElement('a')
  back.href = location.pathname
  back.textContent = '테이블 모드'
  header.append(title, back)
  const panel = document.createElement('section')
  panel.className = 'sculpt-panel'
  panel.innerHTML = `
    <p role="status"></p>
    <label class="sculpt-collision-mode" hidden>충돌 방식
      <select>
        <option value="shake">흔들기</option>
        <option value="throw">손으로 던지기</option>
      </select>
    </label>
    <div><button type="button">시작 · 센서 허용</button><button type="button" disabled>불기 시작</button><button type="button" disabled>초기화</button></div>
  `
  const status = panel.querySelector('p')
  const collisionControls = panel.querySelector('label')
  const collisionMode = collisionControls.querySelector('select')
  const [start, blowButton, resetButton] = panel.querySelectorAll('button')
  app.append(header, panel)
  status.textContent = '시작을 눌러 기울기와 흔들기를 사용하세요.'

  const scene = new Scene()
  scene.background = new Color(0x24262b)
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 4)
  camera.position.z = 1
  let renderer
  try {
    renderer = new WebGLRenderer({ antialias: true })
  } catch {
    status.textContent = '이 브라우저에서 WebGL을 사용할 수 없습니다.'
    start.disabled = true
    return () => { header.remove(); panel.remove() }
  }
  const canvas = renderer.domElement
  canvas.setAttribute('aria-label', '누른 채 기울여 조형하고, 형태 확정 후 드래그해 회전하는 화면')
  app.prepend(canvas)
  const keyLight = new DirectionalLight(0xffffff, 3)
  keyLight.position.set(1, 2, 3)
  scene.add(new AmbientLight(0xffffff, 1.3), keyLight)
  const position = new Group()
  const display = new Group()
  display.rotation.x = VIEW_TILT
  position.add(display)
  scene.add(position)

  let inflation = 0
  const dents = createDents()
  const right = new Vector3(), tangent = new Vector3()
  const bounds = new Box3(), relativeBounds = new Box3()
  const contacts = {
    x: [new Vector3(), new Vector3()],
    y: [new Vector3(), new Vector3()],
  }
  const axis = new Vector3(0, 1, 0)
  const gravity = { direction: new Vector3(0, -1, 0), vector: new Vector3(0, -1, 0) }
  let axialHeight = CUP_HEIGHT, deformed = false
  function deformPositions(positions, localAxis, profile) {
    right.set(1, 0, 0).addScaledVector(localAxis, -localAxis.x).normalize()
    tangent.crossVectors(localAxis, right)
    axialHeight = Math.max(0.05, CUP_HEIGHT * localAxis.y + 0.03 * localAxis.x)
    if (!deformed && !inflation) return
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2]
      const height = x * localAxis.x + y * localAxis.y + z * localAxis.z
      const radialX = x - height * localAxis.x
      const radialY = y - height * localAxis.y
      const radialZ = z - height * localAxis.z
      const radius = Math.hypot(radialX, radialY, radialZ)
      if (radius < 1e-8) continue
      const profileHeight = profile[(i / 3) % profile.length].y / CUP_HEIGHT
      // The body expands most. Both the floor and the open lip stay anchored.
      const body = MathUtils.smoothstep(profileHeight, 0.03, 0.43)
        * (1 - MathUtils.smoothstep(profileHeight, 0.58, 1))
      const angle = Math.atan2(x * tangent.x + y * tangent.y + z * tangent.z,
        x * right.x + y * right.y + z * right.z)
      const dent = deformed ? dents.sample(height / axialHeight, angle) : 0
      const scale = (1 + inflation * body / radius) * (1 - dent)
      positions[i] = height * localAxis.x + radialX * scale
      positions[i + 1] = height * localAxis.y + radialY * scale
      positions[i + 2] = height * localAxis.z + radialZ * scale
    }
  }
  const params = {
    cupThickness: 3, cupSweep: 360, showProfileCup: true,
    showCupAxis: false, showCupProfile: false, cupWireframe: false,
  }
  const cup = createProfileCup(null, params, { floatingParent: display, deformPositions })
  let dirty = true, viewChanged = false
  const projected = new Vector3()
  function drawShape() {
    if (dirty) {
      gravity.direction.copy(axis).applyQuaternion(display.quaternion).negate()
      cup.update(gravity)
    }
    if (!dirty && !viewChanged) return
    // Use the rotated silhouette for boundary contacts, keeping each contact
    // vertex in cup coordinates so an impact dents the correct surface.
    bounds.makeEmpty()
    const { attributes, boundingSphere } = cup.mesh.geometry
    const vertices = attributes.position
    const displayScale = Math.min(1, 0.112 / boundingSphere.radius)
    display.scale.setScalar(displayScale)
    for (let i = 0; i < vertices.count; i++) {
      const x = vertices.getX(i), y = vertices.getY(i), z = vertices.getZ(i)
      projected.set(x, y, z).applyQuaternion(display.quaternion).multiplyScalar(displayScale)
      if (projected.x < bounds.min.x) { bounds.min.x = projected.x; contacts.x[0].set(x, y, z) }
      if (projected.x > bounds.max.x) { bounds.max.x = projected.x; contacts.x[1].set(x, y, z) }
      if (projected.y < bounds.min.y) { bounds.min.y = projected.y; contacts.y[0].set(x, y, z) }
      if (projected.y > bounds.max.y) { bounds.max.y = projected.y; contacts.y[1].set(x, y, z) }
    }
    const centerX = (bounds.min.x + bounds.max.x) / 2
    const centerY = (bounds.min.y + bounds.max.y) / 2
    display.position.set(-centerX, -centerY, 0)
    relativeBounds.min.set(bounds.min.x - centerX, bounds.min.y - centerY, 0)
    relativeBounds.max.set(bounds.max.x - centerX, bounds.max.y - centerY, 0)
    dirty = false
    viewChanged = false
  }

  const velocity = new Vector3(), motion = new Vector3(), baseline = new Vector3()
  const flickInput = createFlickInput()
  let headingToWall = false, baselineReady = false
  let orientation = null, reference = null, screenAngle = 0
  let pointer = null, startX = 0, startY = 0, throwDrag = null
  let state = 'idle', started = false, starting = false, disposed = false
  let orientationAllowed = false, motionAllowed = false
  let microphone = null, readBlow = null, micMessage = ''
  let frame, previousTime = 0
  function announce() {
    const collisionHint = collisionMode.value === 'throw'
      ? '컵을 끌었다 놓으면 날아갑니다. 빈 곳을 드래그하면 회전합니다.'
      : '벽 쪽으로 휴대폰을 짧게 움직이세요. 드래그하면 회전합니다.'
    const hint = {
      idle: '시작을 눌러 기울기와 흔들기를 사용하세요.',
      ready: '화면을 누른 채 기울이세요. 센서 없이도 드래그할 수 있어요.',
      shaping: '축을 조절하는 중 · 손을 떼면 형태가 확정됩니다.',
      fixed: `형태 확정 · ${readBlow ? '마이크에 숨을 불어보세요. ' : ''}${collisionHint}`,
    }[state]
    collisionControls.hidden = state !== 'fixed'
    blowButton.disabled = state !== 'fixed'
    blowButton.textContent = readBlow ? '불기 멈추기' : microphone ? '마이크 연결 취소' : '불기 시작'
    const message = [hint, micMessage].filter(Boolean).join(' ')
    if (status.textContent !== message) status.textContent = message
  }
  function closeMicrophone() {
    const capture = microphone
    microphone = null
    readBlow = null
    capture?.close()
  }
  async function startMicrophone() {
    if (microphone) return
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext) {
      micMessage = '마이크는 지원 브라우저의 HTTPS 연결에서 사용할 수 있어요.'
      announce()
      return
    }
    let capture
    try {
      capture = openMicrophone()
      microphone = capture
      micMessage = '마이크 권한 대기 중.'
      announce()
      const input = await capture.ready
      if (!input || microphone !== capture) return
      readBlow = createBlowInput(input.analyser)
      micMessage = ''
      for (const track of input.stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (microphone !== capture) return
          closeMicrophone()
          micMessage = '마이크가 끊겼어요. 불기 시작을 눌러 다시 연결하세요.'
          announce()
        })
      }
    } catch (error) {
      if (capture && microphone !== capture) return
      closeMicrophone()
      micMessage = error.name === 'NotAllowedError' ? '마이크 권한이 꺼져 있어요.' : '마이크를 연결할 수 없어요.'
    }
    announce()
  }
  function toggleBlowing() {
    if (state !== 'fixed') return
    if (microphone) {
      closeMicrophone()
      micMessage = ''
      announce()
    } else {
      void startMicrophone()
    }
  }
  async function begin() {
    if (starting) return
    starting = true
    start.disabled = true
    // Launch both iOS sensor permission calls from the same user gesture.
    const permissions = Promise.all([
      requestSensor(window.DeviceOrientationEvent),
      requestSensor(window.DeviceMotionEvent),
    ])
    const [tilt, motionSensor] = await permissions
    if (disposed) return
    orientationAllowed = tilt
    motionAllowed = motionSensor
    if (!started) state = 'ready'
    started = true
    starting = false
    start.disabled = false
    resetButton.disabled = false
    announce()
  }
  function applyTilt(input) {
    axis.set(-input.x * Math.sin(input.tilt), Math.cos(input.tilt), input.y * Math.sin(input.tilt))
    dirty = true
  }
  function onOrientation(event) {
    if (!orientationAllowed || ![event.beta, event.gamma].every(Number.isFinite)) return
    const angle = screen.orientation?.angle ?? window.orientation ?? 0
    orientation = orientationQuaternion(event.alpha ?? 0, event.beta, event.gamma, angle)
    if (state === 'shaping') {
      if (!reference || angle !== screenAngle) reference = orientation.clone()
      applyTilt(tiltInput(reference, orientation))
    }
    screenAngle = angle
  }
  function onMotion(event) {
    if (!motionAllowed || state !== 'fixed' || collisionMode.value !== 'shake' || document.hidden) return
    const linear = event.acceleration
    const sample = [linear?.x, linear?.y].every(Number.isFinite) ? linear : event.accelerationIncludingGravity
    if (![sample?.x, sample?.y].every(Number.isFinite)) return
    motion.set(sample.x, sample.y, 0)
    if (sample !== linear) {
      if (!baselineReady) { baseline.copy(motion); baselineReady = true }
      baseline.lerp(motion, 0.12)
      motion.sub(baseline)
    }
    const angle = screen.orientation?.angle ?? window.orientation ?? 0
    motion.applyAxisAngle(SCREEN_NORMAL, -MathUtils.degToRad(angle))
    const flick = flickInput.sample(motion.x, motion.y, performance.now())
    if (!flick || headingToWall) return
    velocity.set(0, 0, 0)
    velocity[flick.axis] = flick.velocity
    headingToWall = true
  }
  function grabCup(event) {
    const rect = canvas.getBoundingClientRect()
    const unit = 2 * camera.right / rect.width
    const x = (event.clientX - rect.left - rect.width / 2) * unit - position.position.x
    const y = (rect.top + rect.height / 2 - event.clientY) * unit - position.position.y
    const padding = 10 * unit
    if (x < relativeBounds.min.x - padding || x > relativeBounds.max.x + padding
      || y < relativeBounds.min.y - padding || y > relativeBounds.max.y + padding) return
    throwDrag = { unit, fromX: position.position.x, fromY: position.position.y }
    velocity.set(0, 0, 0)
    headingToWall = false
  }
  function changeCollisionMode() {
    if (pointer !== null) onEnd({ pointerId: pointer, type: 'pointercancel' })
    flickInput.reset()
    baselineReady = false
    announce()
  }
  function onDown(event) {
    if (pointer !== null || !['ready', 'fixed'].includes(state) || event.button !== 0 || !event.isPrimary) return
    pointer = event.pointerId
    canvas.setPointerCapture(pointer)
    startX = event.clientX
    startY = event.clientY
    if (state === 'fixed') {
      if (collisionMode.value === 'throw') grabCup(event)
      return
    }
    reference = orientation?.clone() ?? null
    state = 'shaping'
    params.showCupAxis = true
    announce()
    dirty = true
  }
  function onMove(event) {
    if (pointer !== event.pointerId) return
    if (throwDrag) {
      position.position.x = throwDrag.fromX + (event.clientX - startX) * throwDrag.unit
      position.position.y = throwDrag.fromY + (startY - event.clientY) * throwDrag.unit
      stepScreenMotion(position.position, velocity, relativeBounds, camera.right, camera.top, 0, impact)
      return
    }
    if (state === 'fixed') {
      const dx = event.clientX - startX, dy = event.clientY - startY
      startX = event.clientX
      startY = event.clientY
      if (!dx && !dy) return
      display.rotation.x = MathUtils.clamp(display.rotation.x + dy * 0.009, -Math.PI / 2, Math.PI / 2)
      display.rotation.y = MathUtils.euclideanModulo(display.rotation.y + dx * 0.009, Math.PI * 2)
      viewChanged = true
      return
    }
    if (reference) return
    const x = event.clientX - startX, y = startY - event.clientY
    const length = Math.hypot(x, y)
    applyTilt(length ? { x: x / length, y: y / length, tilt: Math.min(length / 130, 1) * Math.PI / 4 }
      : { x: 0, y: 0, tilt: 0 })
  }
  function onEnd(event) {
    if (pointer !== event.pointerId) return
    if (event.type === 'pointerup') onMove(event)
    pointer = null
    if (throwDrag) {
      throwDrag = null
      if (event.type !== 'pointerup') return
      const dx = event.clientX - startX, dy = startY - event.clientY
      const distance = Math.hypot(dx, dy)
      if (distance < 8) return
      const speed = MathUtils.lerp(0.28, 0.80, MathUtils.smoothstep(distance, 8, 150))
      velocity.set(dx, dy, 0).setLength(speed)
      headingToWall = true
      return
    }
    if (state === 'fixed') return
    reference = null
    params.showCupAxis = false
    if (event.type === 'pointerup') state = 'fixed'
    else {
      axis.set(0, 1, 0)
      state = 'ready'
    }
    announce()
    dirty = true
  }
  function reset() {
    closeMicrophone()
    micMessage = ''
    const captured = pointer
    pointer = null
    throwDrag = null
    if (captured !== null && canvas.hasPointerCapture(captured)) canvas.releasePointerCapture(captured)
    reference = null
    inflation = 0
    cup.restoreForModeling()
    dents.clear()
    deformed = false
    axis.set(0, 1, 0)
    display.rotation.set(VIEW_TILT, 0, 0)
    position.position.set(0, 0, 0)
    velocity.set(0, 0, 0)
    flickInput.reset()
    headingToWall = false
    baselineReady = false
    params.showCupAxis = false
    state = 'ready'
    dirty = true
    announce()
  }
  function impact(dimension, side, speed) {
    if (!headingToWall) return
    headingToWall = false
    const point = contacts[dimension][side < 0 ? 0 : 1]
    const height = point.dot(cup.localAxis) / axialHeight
    const angle = Math.atan2(point.dot(tangent), point.dot(right))
    if (dents.impact(height, angle, speed)) {
      deformed = true
      cup.restoreForModeling()
      dirty = true
    }
  }
  function resize() {
    const width = Math.max(1, app.clientWidth), height = Math.max(1, app.clientHeight)
    const unit = 0.145 / Math.min(width, height)
    camera.right = width * unit
    camera.left = -camera.right
    camera.top = height * unit
    camera.bottom = -camera.top
    camera.updateProjectionMatrix()
    stepScreenMotion(position.position, velocity, relativeBounds, camera.right, camera.top, 0, () => {})
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
    renderer.setSize(width, height)
  }
  function visibility(event) {
    if (!document.hidden && event.type !== 'pagehide') return
    if (pointer !== null) onEnd({ pointerId: pointer, type: 'pointercancel' })
    flickInput.reset()
    headingToWall = false
    baselineReady = false
    velocity.set(0, 0, 0)
    if (microphone) {
      closeMicrophone()
      micMessage = '마이크가 꺼졌어요. 불기 시작을 눌러 다시 연결하세요.'
      announce()
    }
  }
  function render(now) {
    const dt = Math.min((now - (previousTime || now)) / 1000, 0.034)
    previousTime = now
    if (state === 'fixed' && !document.hidden) {
      const grown = readBlow ? growInflation(inflation, readBlow(), dt) : inflation
      if (grown > inflation) {
        inflation = grown
        cup.restoreForModeling()
        dirty = true
      }
      drawShape()
      if (!headingToWall) velocity.multiplyScalar(Math.exp(-1.65 * dt))
      stepScreenMotion(position.position, velocity, relativeBounds, camera.right, camera.top, dt, impact)
    }
    drawShape()
    renderer.render(scene, camera)
    frame = requestAnimationFrame(render)
  }

  const listeners = [
    [start, 'click', begin], [blowButton, 'click', toggleBlowing], [resetButton, 'click', reset],
    [collisionMode, 'change', changeCollisionMode],
    [canvas, 'pointerdown', onDown], [canvas, 'pointermove', onMove],
    [canvas, 'pointerup', onEnd], [canvas, 'pointercancel', onEnd], [canvas, 'lostpointercapture', onEnd],
    [window, 'deviceorientation', onOrientation], [window, 'devicemotion', onMotion],
    [window, 'resize', resize], [window, 'pagehide', visibility], [document, 'visibilitychange', visibility],
  ]
  for (const [target, name, handler] of listeners) target.addEventListener(name, handler)
  drawShape()
  resize()
  frame = requestAnimationFrame(render)
  return () => {
    disposed = true
    for (const [target, name, handler] of listeners) target.removeEventListener(name, handler)
    cancelAnimationFrame(frame)
    closeMicrophone()
    cup.dispose()
    renderer.dispose()
    canvas.remove()
    panel.remove()
    header.remove()
  }
}
