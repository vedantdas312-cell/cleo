import { useEffect, useRef } from 'react';

// Specialize the supplied shader to its default warp + random dithering.
// Render the original 741 × 425 design at up to 2x display resolution.
const fragment = `#version 300 es
precision highp float;
uniform float time;
uniform vec2 resolution;
out vec4 color;
float hash21(vec2 p) {
  p = fract(p * vec2(0.3183099, 0.3678794)) + 0.1;
  p += dot(p, p + 19.19);
  return fract(p.x * p.y);
}
void main() {
  float t = .5 * time;
  vec2 p = gl_FragCoord.xy - .5 * resolution;
  vec2 uv = (p / resolution * vec2(741.,425.) + .5) * .003;
  for (float i = 1.; i < 6.; i++) {
    uv.x += .6 / i * cos(i * 2.5 * uv.y + t);
    uv.y += .6 / i * cos(i * 1.5 * uv.x + t);
  }
  float shape = smoothstep(.02, 1., .15 / max(.001, abs(sin(t - uv.y - uv.x))));
  color = vec4(mix(vec3(239,103,28),vec3(255,198,145),step(hash21(p),shape))/255.,1.);
}`;
const vertex = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
}`;

export function Dithering({speed}: {speed: number}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext('webgl2', {antialias:false, depth:false});
    if (!gl) return;
    const program = gl.createProgram();
    if (!program) return;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) { gl.deleteProgram(program); return; }
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return; }
    gl.useProgram(program);
    const time = gl.getUniformLocation(program, 'time');
    const size = gl.getUniformLocation(program, 'resolution');
    let frame = 0, last = -Infinity, visible = true;
    const start = performance.now();
    function draw(now: number) {
      if (!gl || gl.isContextLost()) return;
      if (now - last >= 1000 / 24) {
        last = now;
        gl.uniform1f(time, (now - start) * speed / 1000);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      frame = requestAnimationFrame(draw);
    }
    function resume() {
      cancelAnimationFrame(frame);
      if (visible && !document.hidden) frame = requestAnimationFrame(draw);
    }
    const resize = new ResizeObserver(() => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform2f(size,canvas.width,canvas.height);
      last = -Infinity;
    });
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; resume(); });
    resize.observe(canvas);
    observer.observe(canvas);
    document.addEventListener('visibilitychange', resume);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', resume);
      observer.disconnect();
      resize.disconnect();
      gl.deleteProgram(program);
    };
  }, [speed]);
  return <canvas className="warp" aria-hidden="true" ref={ref}/>;
}
