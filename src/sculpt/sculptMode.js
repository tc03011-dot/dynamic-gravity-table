import {
  AmbientLight, Box3, Color, DirectionalLight, Group, MathUtils,
  OrthographicCamera, Scene, Vector3, WebGLRenderer,
} from 'three'
import { orientationQuaternion, tiltInput } from '../controls/mobileGravity.js'
import { openMicrophone } from '../controls/microphoneInput.js'
import { createProfileCup } from '../objects/createProfileCup.js'
import { createDents, createVoiceInput, extendProfile, stepScreenMotion } from './sculptShape.js'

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
  panel.innerHTML = '<p role="status"></p><div><button type="button">시작 · 센서 허용</button><button type="button" disabled>초기화</button></div>'
  const status = panel.querySelector('p')
  const [start, resetButton] = panel.querySelectorAll('button')
  app.append(header, panel)
  status.textContent = '시작을 눌러 기울기, 흔들기, 마이크를 사용하세요.'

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

  const voice = { offsets: new Float32Array(65), version: 0 }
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
  function deformPositions(positions, localAxis) {
    right.set(1, 0, 0).addScaledVector(localAxis, -localAxis.x).normalize()
    tangent.crossVectors(localAxis, right)
    axialHeight = Math.max(0.05, CUP_HEIGHT * localAxis.y + 0.03 * localAxis.x)
    if (!deformed) return
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2]
      const height = x * localAxis.x + y * localAxis.y + z * localAxis.z
      const angle = Math.atan2(x * tangent.x + y * tangent.y + z * tangent.z,
        x * right.x + y * right.y + z * right.z)
      const dent = dents.sample(height / axialHeight, angle)
      positions[i] = x + (height * localAxis.x - x) * dent
      positions[i + 1] = y + (height * localAxis.y - y) * dent
      positions[i + 2] = z + (height * localAxis.z - z) * dent
    }
  }
  const params = {
    cupThickness: 3, cupSweep: 360, showProfileCup: true,
    showCupAxis: false, showCupProfile: false, cupWireframe: false,
  }
  const cup = createProfileCup(null, params, { floatingParent: display, deformPositions })
  cup.setRecording(voice)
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
    const vertices = cup.mesh.geometry.attributes.position
    for (let i = 0; i < vertices.count; i++) {
      const x = vertices.getX(i), y = vertices.getY(i), z = vertices.getZ(i)
      projected.set(x, y, z).applyQuaternion(display.quaternion)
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
  let lastMotion = 0, baselineReady = false
  let orientation = null, reference = null, screenAngle = 0
  let pointer = null, startX = 0, startY = 0
  let state = 'idle', started = false, starting = false, disposed = false
  let orientationAllowed = false, motionAllowed = false
  let microphone = null, readVoice = null, micMessage = ''
  let frame, previousTime = 0
  function announce() {
    const hint = {
      idle: '시작을 눌러 기울기, 흔들기, 마이크를 사용하세요.',
      ready: '화면을 누른 채 기울이세요. 센서 없이도 드래그할 수 있어요.',
      shaping: '축을 조절하는 중 · 손을 떼면 형태가 확정됩니다.',
      fixed: `형태 확정 · 드래그해 컵을 돌려보세요. ${readVoice ? '소리와 흔들기로' : '흔들기로'} 표면을 바꿀 수 있어요.`,
    }[state]
    const message = [hint, micMessage].filter(Boolean).join(' ')
    if (status.textContent !== message) status.textContent = message
  }
  function closeMicrophone() {
    const capture = microphone
    microphone = null
    readVoice = null
    capture?.close()
  }
  async function startMicrophone() {
    if (microphone) return
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext) {
      micMessage = '마이크는 지원 브라우저의 HTTPS 연결에서 사용할 수 있어요.'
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
      readVoice = createVoiceInput(input.analyser, input.sampleRate)
      micMessage = ''
      for (const track of input.stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (microphone !== capture) return
          closeMicrophone()
          micMessage = '마이크가 끊겼어요. 시작 버튼으로 다시 연결할 수 있어요.'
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
  async function begin() {
    if (starting) return
    starting = true
    start.disabled = true
    // Launch both iOS sensor permission calls from the same user gesture.
    const permissions = Promise.all([
      requestSensor(window.DeviceOrientationEvent),
      requestSensor(window.DeviceMotionEvent),
    ])
    void startMicrophone()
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
    if (!motionAllowed || state !== 'fixed' || document.hidden) return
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
    if (motion.length() < 0.50) motion.set(0, 0, 0)
    motion.clampLength(0, 22).multiplyScalar(-0.19)
    lastMotion = performance.now()
  }
  function onDown(event) {
    if (pointer !== null || !['ready', 'fixed'].includes(state) || event.button !== 0 || !event.isPrimary) return
    pointer = event.pointerId
    canvas.setPointerCapture(pointer)
    startX = event.clientX
    startY = event.clientY
    if (state === 'fixed') return
    reference = orientation?.clone() ?? null
    state = 'shaping'
    params.showCupAxis = true
    announce()
    dirty = true
  }
  function onMove(event) {
    if (pointer !== event.pointerId) return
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
    const captured = pointer
    pointer = null
    if (captured !== null && canvas.hasPointerCapture(captured)) canvas.releasePointerCapture(captured)
    reference = null
    voice.offsets.fill(0)
    voice.version++
    dents.clear()
    deformed = false
    axis.set(0, 1, 0)
    display.rotation.set(VIEW_TILT, 0, 0)
    position.position.set(0, 0, 0)
    velocity.set(0, 0, 0)
    lastMotion = 0
    baselineReady = false
    params.showCupAxis = false
    state = 'ready'
    dirty = true
    announce()
  }
  function impact(dimension, side, speed) {
    const point = contacts[dimension][side < 0 ? 0 : 1]
    const height = point.dot(cup.localAxis) / axialHeight
    const angle = Math.atan2(point.dot(tangent), point.dot(right))
    if (dents.impact(height, angle, speed)) {
      deformed = true
      voice.version++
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
    lastMotion = 0
    baselineReady = false
    velocity.set(0, 0, 0)
    if (microphone) {
      closeMicrophone()
      micMessage = '마이크가 꺼졌어요. 시작 버튼으로 다시 연결할 수 있어요.'
      announce()
    }
  }
  function render(now) {
    const dt = Math.min((now - (previousTime || now)) / 1000, 0.034)
    previousTime = now
    if (state === 'fixed' && !document.hidden) {
      if (readVoice && extendProfile(voice.offsets, readVoice(), dt)) {
        voice.version++
        dirty = true
      }
      drawShape()
      if (now - lastMotion < 105 && lastMotion) velocity.addScaledVector(motion, dt)
      velocity.multiplyScalar(Math.exp(-1.65 * dt)).clampLength(0, 0.80)
      stepScreenMotion(position.position, velocity, relativeBounds, camera.right, camera.top, dt, impact)
    }
    drawShape()
    renderer.render(scene, camera)
    frame = requestAnimationFrame(render)
  }

  const listeners = [
    [start, 'click', begin], [resetButton, 'click', reset],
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
