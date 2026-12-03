export function openMicrophone() {
  const audio = new AudioContext()
  let closed = false
  let stream, source, analyser
  function close() {
    if (closed) return
    closed = true
    source?.disconnect()
    analyser?.disconnect()
    stream?.getTracks().forEach((track) => track.stop())
    audio.close().catch(() => {})
  }
  const ready = (async () => {
    try {
      // Resume inside the initiating gesture, before the permission prompt.
      await audio.resume()
      if (closed) return null
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      if (closed) {
        input.getTracks().forEach((track) => track.stop())
        return null
      }
      stream = input
      analyser = audio.createAnalyser()
      analyser.fftSize = 2048
      source = audio.createMediaStreamSource(input)
      source.connect(analyser)
      return { stream, analyser, sampleRate: audio.sampleRate }
    } catch (error) {
      close()
      throw error
    }
  })()
  return { ready, close }
}
