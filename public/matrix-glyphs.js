// 把每个字符作为一个实例提交，共用四个顶点和一张字形图集。
const MatrixGlyphs = (() => {
  const vertex = `#version 300 es
    layout(location = 0) in vec2 corner;
    layout(location = 1) in vec2 origin;
    layout(location = 2) in vec2 tile;
    layout(location = 3) in float opacity;
    uniform vec2 viewSize;
    uniform vec2 cellSize;
    uniform vec2 atlasGrid;
    uniform vec2 tileInset;
    out vec2 uv;
    out float alpha;
    void main() {
      vec2 position = (origin + corner * cellSize) / viewSize;
      gl_Position = vec4(position.x * 2.0 - 1.0, 1.0 - position.y * 2.0, 0.0, 1.0);
      uv = (tile + mix(tileInset, 1.0 - tileInset, corner)) / atlasGrid;
      alpha = opacity;
    }`;
  const fragment = `#version 300 es
    precision highp float;
    uniform sampler2D glyphs;
    in vec2 uv;
    in float alpha;
    out vec4 color;
    void main() {
      color = texture(glyphs, uv) * alpha;
    }`;

  function attachShader(gl, program, type, source) {
    const shader = gl.createShader(type);
    if (!shader) return false;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
    return true;
  }

  function create(canvas, cellWidth, cellHeight, capacity) {
    const gl = canvas.getContext('webgl2', {
      alpha: true, premultipliedAlpha: true, antialias: false,
      depth: false, stencil: false, failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return null;

    const program = gl.createProgram();
    const quad = gl.createBuffer();
    const instances = gl.createBuffer();
    const vao = gl.createVertexArray();
    const texture = gl.createTexture();
    const release = () => {
      gl.deleteTexture(texture);
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(instances);
      gl.deleteBuffer(quad);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
    if (!program || !quad || !instances || !vao || !texture ||
        !attachShader(gl, program, gl.VERTEX_SHADER, vertex) ||
        !attachShader(gl, program, gl.FRAGMENT_SHADER, fragment)) {
      release();
      return null;
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      release();
      return null;
    }

    const batch = new Float32Array(capacity * 5);
    const stride = 5 * Float32Array.BYTES_PER_ELEMENT;
    let count = 0;
    gl.useProgram(program);
    const viewSize = gl.getUniformLocation(program, 'viewSize');
    const atlasGrid = gl.getUniformLocation(program, 'atlasGrid');
    const tileInset = gl.getUniformLocation(program, 'tileInset');
    gl.uniform2f(gl.getUniformLocation(program, 'cellSize'), cellWidth, cellHeight);
    gl.uniform1i(gl.getUniformLocation(program, 'glyphs'), 0);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, batch.byteLength, gl.DYNAMIC_DRAW);
    for (const [location, size, offset] of [[1, 2, 0], [2, 2, 8], [3, 1, 16]]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, 1);
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    return {
      resize(width, height) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(viewSize, width, height);
      },
      setAtlas(atlas, tileWidth, tileHeight) {
        gl.uniform2f(atlasGrid, atlas.width / tileWidth, atlas.height / tileHeight);
        gl.uniform2f(tileInset, 0.5 / tileWidth, 0.5 / tileHeight);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      },
      glyph(x, y, character, tone, opacity) {
        const offset = count * 5;
        batch[offset] = x;
        batch[offset + 1] = y;
        batch[offset + 2] = character;
        batch[offset + 3] = tone;
        batch[offset + 4] = opacity;
        count++;
      },
      draw() {
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (!count) return;
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch, 0, count * 5);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        count = 0;
      },
      release,
    };
  }

  return { create };
})();
