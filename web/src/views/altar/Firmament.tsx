// The fire behind the Seal: slow smoke that rises through it, as from a censer. It burns hotter the more
// waits on you, pales to gilt when nothing does, and quickens while a model is thinking. One small WebGL
// canvas at half resolution and thirty frames a second, stopped whenever it cannot be seen. Decoration
// only: where there is no WebGL, in quiet rites, or with reduced motion, the Seal keeps its still glow.
import { useEffect, useRef } from 'react'
import { rite } from '../../aether'

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }'
const FRAG = `precision mediump float;
uniform vec2 u_res; uniform float u_t, u_heat, u_busy; uniform vec2 u_p;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1.,0.)), f.x), mix(hash(i+vec2(0.,1.)), hash(i+vec2(1.,1.)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a*noise(p); p = p*2.03 + vec2(17.3, 9.1); a *= .5; } return s; }
void main(){
  vec2 uv = (gl_FragCoord.xy - .5*u_res) / u_res.y;
  float d = length(uv);
  vec2 q = uv*2.7; q.y -= u_t*.05;
  vec2 w = vec2(fbm(q + vec2(0., u_t*.04)), fbm(q + vec2(5.2, 1.3 - u_t*.03)));
  float n = fbm(q + w*1.7 + (uv - u_p)*.35);
  float body = smoothstep(.36, .82, n);
  float fall = smoothstep(.56, .1, d);
  float a = body * fall * (.17 + .33*u_heat + .1*u_busy);
  vec3 blood = vec3(.56, .08, .06), ember = vec3(.95, .33, .15), gilt = vec3(.78, .6, .27);
  vec3 col = mix(blood, mix(gilt, ember, clamp(u_heat*2., 0., 1.)), smoothstep(.5, .92, n));
  float fold = 1. - smoothstep(0., .05, abs(w.x - w.y));
  col += ember * fold * (.18 + .5*u_busy);
  gl_FragColor = vec4(col*a, a);
}`

export function Firmament({ heat, busy }: { heat: number; busy: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const want = useRef({ heat, busy })
  want.current = { heat, busy }
  useEffect(() => {
    const cv = ref.current
    if (!cv || rite.level !== 'full' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const gl = cv.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' })
    if (!gl) return
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return
    gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const U = { res: gl.getUniformLocation(prog, 'u_res'), t: gl.getUniformLocation(prog, 'u_t'), heat: gl.getUniformLocation(prog, 'u_heat'), busy: gl.getUniformLocation(prog, 'u_busy'), p: gl.getUniformLocation(prog, 'u_p') }
    const fit = () => { const s = Math.max(96, Math.min(340, Math.round(cv.clientWidth * 0.5))); if (cv.width !== s) { cv.width = cv.height = s; gl.viewport(0, 0, s, s) } }
    fit()
    const ro = new ResizeObserver(fit); ro.observe(cv)
    let raf = 0, seen = true, last = 0, heatNow = want.current.heat, busyNow = 0, px = 0, py = 0, tx = 0, ty = 0
    const t0 = performance.now() - Math.random() * 60_000
    const move = (e: PointerEvent) => { const b = cv.getBoundingClientRect(); tx = Math.max(-1, Math.min(1, (e.clientX - b.left - b.width / 2) / b.width)); ty = Math.max(-1, Math.min(1, -(e.clientY - b.top - b.height / 2) / b.height)) }
    window.addEventListener('pointermove', move, { passive: true })
    const frame = (now: number) => {
      raf = 0
      if (!seen || document.visibilityState !== 'visible') return
      raf = requestAnimationFrame(frame)
      if (now - last < 32) return // thirty frames a second is plenty for smoke
      last = now
      heatNow += (want.current.heat - heatNow) * 0.04; busyNow += ((want.current.busy ? 1 : 0) - busyNow) * 0.05; px += (tx - px) * 0.05; py += (ty - py) * 0.05
      gl.uniform2f(U.res, cv.width, cv.height); gl.uniform1f(U.t, (now - t0) / 1000); gl.uniform1f(U.heat, heatNow); gl.uniform1f(U.busy, busyNow); gl.uniform2f(U.p, px, py)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (!cv.classList.contains('lit')) cv.classList.add('lit')
    }
    const wake = () => { if (!raf && seen && document.visibilityState === 'visible') raf = requestAnimationFrame(frame) }
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; wake() }); io.observe(cv)
    document.addEventListener('visibilitychange', wake)
    wake()
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', wake); gl.getExtension('WEBGL_lose_context')?.loseContext() }
  }, [])
  return <canvas ref={ref} className="firmament" aria-hidden />
}
