import { MathUtils } from 'three'

const MAX_DENT = 0.43

export function createBlowInput(analyser) {
  const waveform = new Float32Array(analyser.fftSize)
  return () => {
    analyser.getFloatTimeDomainData(waveform)
    let sum = 0, squared = 0
    for (const value of waveform) {
      sum += value
      squared += value * value
    }
    const mean = sum / waveform.length
    const pressure = Math.sqrt(Math.max(0, squared / waveform.length - mean * mean))
    return MathUtils.smoothstep(pressure, 0.006, 0.065)
  }
}

export function growInflation(radius, pressure, dt) {
  // A wider body takes more air to expand by the same amount.
  return radius + 0.085 * pressure * dt / Math.sqrt(1 + radius / 0.045)
}

export function createDents() {
  // Accumulate dents in height/angle space and interpolate across the seam.
  const rows = 25, columns = 48
  const values = new Float32Array(rows * columns)
  const impact = (height, angle, speed) => {
    const amount = MathUtils.clamp((speed - 0.045) * 0.40, 0, 0.19)
    if (!amount) return false
    let changed = false
    for (let row = 0; row < rows; row++) {
      const distance = Math.abs(row / (rows - 1) - height)
      const weight = 1 - MathUtils.smoothstep(distance, 0.03, 0.26)
      if (!weight) continue
      for (let column = 0; column < columns; column++) {
        const facing = Math.cos(column / columns * Math.PI * 2 - angle)
        const index = row * columns + column
        const dent = Math.min(MAX_DENT, values[index] + amount * weight * MathUtils.smoothstep(facing, 0.3, 1))
        if (dent > values[index] + 1e-7) {
          values[index] = dent
          changed = true
        }
      }
    }
    return changed
  }
  const sample = (height, angle) => {
    const row = MathUtils.clamp(height, 0, 1) * (rows - 1)
    const column = MathUtils.euclideanModulo(angle / (Math.PI * 2) * columns, columns)
    const lo = Math.floor(row), hi = Math.min(rows - 1, lo + 1)
    const left = Math.floor(column), right = (left + 1) % columns
    const x = column - left
    return MathUtils.lerp(
      MathUtils.lerp(values[lo * columns + left], values[lo * columns + right], x),
      MathUtils.lerp(values[hi * columns + left], values[hi * columns + right], x),
      row - lo,
    )
  }
  return { impact, sample, clear: () => values.fill(0) }
}

export function scaleShake(motion) {
  const strength = Math.min(motion.length(), 22)
  const gate = MathUtils.smoothstep(strength, 0.15, 0.45)
  // Boost small inputs, tapering the added acceleration toward the old maximum.
  const boost = 1.05 * (1 - Math.exp(-strength / 1.4)) * (1 - strength / 22)
  return motion.setLength(-gate * (0.19 * strength + boost))
}

export function stepScreenMotion(position, velocity, bounds, halfWidth, halfHeight, dt, onImpact) {
  for (const [axis, low, high, extent] of [
    ['x', bounds.min.x, bounds.max.x, halfWidth],
    ['y', bounds.min.y, bounds.max.y, halfHeight],
  ]) {
    const min = -extent - low, max = extent - high
    if (min >= max) {
      position[axis] = (min + max) / 2
      velocity[axis] = 0
      continue
    }
    const next = position[axis] + velocity[axis] * dt
    position[axis] = MathUtils.clamp(next, min, max)
    const side = next < min ? -1 : next > max ? 1 : 0
    if (side && side * velocity[axis] > 0) {
      onImpact(axis, side, Math.abs(velocity[axis]))
      velocity[axis] *= -0.58
    }
  }
}
