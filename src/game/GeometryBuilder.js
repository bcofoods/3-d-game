/**
 * 静态几何合并工具（M2）
 *
 * 把大量 box / 圆柱 / 圆锥 / 球 / 平面 / 放样体合并成少量 mesh，
 * 每个顶点带颜色与法线，避免成百上千个图元与每帧法线重算。
 *
 * 颜色统一输出 #rrggbb 字符串；color 也可以是 (x,y,z,nx,ny,nz)=>string。
 * 渲染器未开启背面剔除，绕序不影响可见性，这里只保证法线方向合理。
 */

export function hexToRgb(hex) {
    let h = String(hex).trim().replace("#", "")
    if (h.length === 3) {
        h = h.split("").map((c) => c + c).join("")
    }
    const n = parseInt(h, 16)
    if (Number.isNaN(n)) return [0, 0, 0]
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex(r, g, b) {
    const c = (v) =>
        Math.max(0, Math.min(255, Math.round(v)))
            .toString(16)
            .padStart(2, "0")
    return `#${c(r)}${c(g)}${c(b)}`
}

/** 两色线性混合，t=0 取 a，t=1 取 b */
export function mixColor(a, b, t) {
    const ca = hexToRgb(a)
    const cb = hexToRgb(b)
    return rgbToHex(
        ca[0] + (cb[0] - ca[0]) * t,
        ca[1] + (cb[1] - ca[1]) * t,
        ca[2] + (cb[2] - ca[2]) * t
    )
}

/** 按系数调明暗 */
export function shadeColor(hex, factor) {
    const [r, g, b] = hexToRgb(hex)
    return rgbToHex(r * factor, g * factor, b * factor)
}

function resolveColor(color, x, y, z, nx, ny, nz) {
    if (typeof color === "function") return color(x, y, z, nx, ny, nz)
    return color
}

export default class GeometryBuilder {
    constructor() {
        this.vertices = []
        this.colors = []
        this.normals = []
    }

    _push(p, n, color) {
        this.vertices.push([p[0], p[1], p[2]])
        this.normals.push([n[0], n[1], n[2]])
        this.colors.push(color)
    }

    _tri(p0, p1, p2, n0, n1, n2, c0, c1, c2) {
        this._push(p0, n0, c0)
        this._push(p1, n1, c1)
        this._push(p2, n2, c2)
    }

    /** 绕 Y 轴旋转局部坐标与法线 */
    _rotY(x, y, z, rotY) {
        if (!rotY) return [x, y, z]
        const c = Math.cos(rotY)
        const s = Math.sin(rotY)
        return [x * c + z * s, y, -x * s + z * c]
    }

    /** 长方体，中心 (cx,cy,cz)，尺寸 w/h/d */
    addBox(cx, cy, cz, w, h, d, color, rotY = 0) {
        const x = w / 2
        const y = h / 2
        const z = d / 2
        const faces = [
            // +Z
            { n: [0, 0, 1], p: [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]] },
            // -Z
            { n: [0, 0, -1], p: [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]] },
            // +X
            { n: [1, 0, 0], p: [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]] },
            // -X
            { n: [-1, 0, 0], p: [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]] },
            // +Y
            { n: [0, 1, 0], p: [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]] },
            // -Y
            { n: [0, -1, 0], p: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]] }
        ]

        for (const face of faces) {
            const pts = face.p.map((p) => {
                const r = this._rotY(p[0], p[1], p[2], rotY)
                return [r[0] + cx, r[1] + cy, r[2] + cz]
            })
            const n = this._rotY(face.n[0], face.n[1], face.n[2], rotY)
            const cs = pts.map((p) =>
                resolveColor(color, p[0], p[1], p[2], n[0], n[1], n[2])
            )
            this._tri(pts[0], pts[1], pts[2], n, n, n, cs[0], cs[1], cs[2])
            this._tri(pts[0], pts[2], pts[3], n, n, n, cs[0], cs[2], cs[3])
        }
    }

    /**
     * 圆柱/圆锥（沿 Y 轴）。rTop=0 即圆锥。
     * 中心 (cx,cy,cz)，高度 h。
     */
    addCylinder(cx, cy, cz, rTop, rBottom, h, segments, color, opts = {}) {
        const { capTop = true, capBottom = true, rotY = 0 } = opts
        const y0 = -h / 2
        const y1 = h / 2

        for (let k = 0; k < segments; k++) {
            const a0 = (k / segments) * Math.PI * 2
            const a1 = ((k + 1) / segments) * Math.PI * 2
            const c0 = Math.cos(a0)
            const s0 = Math.sin(a0)
            const c1 = Math.cos(a1)
            const s1 = Math.sin(a1)

            const b0 = [rBottom * c0, y0, rBottom * s0]
            const b1 = [rBottom * c1, y0, rBottom * s1]
            const t0 = [rTop * c0, y1, rTop * s0]
            const t1 = [rTop * c1, y1, rTop * s1]

            // 侧面法线（径向，圆锥时带一点 Y 分量）
            const slope = (rBottom - rTop) / h
            const n0 = [c0, slope, s0]
            const n1 = [c1, slope, s1]
            const nl0 = Math.hypot(n0[0], n0[1], n0[2]) || 1
            const nl1 = Math.hypot(n1[0], n1[1], n1[2]) || 1
            n0[0] /= nl0; n0[1] /= nl0; n0[2] /= nl0
            n1[0] /= nl1; n1[1] /= nl1; n1[2] /= nl1

            const wb0 = this._world(b0, cx, cy, cz, rotY)
            const wb1 = this._world(b1, cx, cy, cz, rotY)
            const wt0 = this._world(t0, cx, cy, cz, rotY)
            const wt1 = this._world(t1, cx, cy, cz, rotY)
            const wn0 = this._rotY(n0[0], n0[1], n0[2], rotY)
            const wn1 = this._rotY(n1[0], n1[1], n1[2], rotY)

            const col = (p, n) => resolveColor(color, p[0], p[1], p[2], n[0], n[1], n[2])
            this._tri(wb0, wb1, wt1, wn0, wn1, wn1,
                col(wb0, wn0), col(wb1, wn1), col(wt1, wn1))
            this._tri(wb0, wt1, wt0, wn0, wn1, wn0,
                col(wb0, wn0), col(wt1, wn1), col(wt0, wn0))

            if (capTop && rTop > 0.001) {
                const ct = this._world([0, y1, 0], cx, cy, cz, rotY)
                const nt = this._rotY(0, 1, 0, rotY)
                this._tri(ct, wt0, wt1, nt, wn0, wn1,
                    col(ct, nt), col(wt0, wn0), col(wt1, wn1))
            }
            if (capBottom && rBottom > 0.001) {
                const cb = this._world([0, y0, 0], cx, cy, cz, rotY)
                const nb = this._rotY(0, -1, 0, rotY)
                this._tri(cb, wb1, wb0, nb, wn1, wn0,
                    col(cb, nb), col(wb1, wn1), col(wb0, wn0))
            }
        }
    }

    /** 圆锥（底面半径 r，高 h，沿 Y 轴，底面在 cy-h/2） */
    addCone(cx, cy, cz, _rTop, rBottom, h, segments, color, opts = {}) {
        this.addCylinder(cx, cy, cz, 0, rBottom, h, segments, color, opts)
    }

    /** 低多边形球（中心 cx,cy,cz，半径 r） */
    addSphere(cx, cy, cz, r, segments, rings, color, opts = {}) {
        const { rotY = 0, scaleY = 1 } = opts
        const point = (phi, theta) => {
            const x = r * Math.sin(phi) * Math.cos(theta)
            const y = r * Math.cos(phi) * scaleY
            const z = r * Math.sin(phi) * Math.sin(theta)
            return [x, y, z]
        }
        for (let j = 0; j < rings; j++) {
            const p0 = (j / rings) * Math.PI
            const p1 = ((j + 1) / rings) * Math.PI
            for (let k = 0; k < segments; k++) {
                const t0 = (k / segments) * Math.PI * 2
                const t1 = ((k + 1) / segments) * Math.PI * 2
                const a = point(p0, t0)
                const b = point(p1, t0)
                const c = point(p1, t1)
                const d = point(p0, t1)
                const wa = this._world(a, cx, cy, cz, rotY)
                const wb = this._world(b, cx, cy, cz, rotY)
                const wc = this._world(c, cx, cy, cz, rotY)
                const wd = this._world(d, cx, cy, cz, rotY)
                const na = this._normOf(a, scaleY)
                const nb = this._normOf(b, scaleY)
                const nc = this._normOf(c, scaleY)
                const nd = this._normOf(d, scaleY)
                const rna = this._rotY(na[0], na[1], na[2], rotY)
                const rnb = this._rotY(nb[0], nb[1], nb[2], rotY)
                const rnc = this._rotY(nc[0], nc[1], nc[2], rotY)
                const rnd = this._rotY(nd[0], nd[1], nd[2], rotY)
                const col = (p, n) => resolveColor(color, p[0], p[1], p[2], n[0], n[1], n[2])
                this._tri(wa, wb, wc, rna, rnb, rnc,
                    col(wa, rna), col(wb, rnb), col(wc, rnc))
                this._tri(wa, wc, wd, rna, rnc, rnd,
                    col(wa, rna), col(wc, rnc), col(wd, rnd))
            }
        }
    }

    _normOf(p, scaleY) {
        const n = [p[0], p[1] / (scaleY * scaleY), p[2]]
        const l = Math.hypot(n[0], n[1], n[2]) || 1
        return [n[0] / l, n[1] / l, n[2] / l]
    }

    /** 水平平面（XZ），可细分，y 为高度 */
    addPlane(cx, y, cz, w, d, color, opts = {}) {
        const { segX = 1, segZ = 1, rotY = 0 } = opts
        const x0 = -w / 2
        const z0 = -d / 2
        const nx = segX
        const nz = segZ
        const grid = []
        for (let j = 0; j <= nz; j++) {
            const row = []
            for (let i = 0; i <= nx; i++) {
                const lx = x0 + (w * i) / nx
                const lz = z0 + (d * j) / nz
                const r = this._rotY(lx, 0, lz, rotY)
                row.push([r[0] + cx, y, r[2] + cz])
            }
            grid.push(row)
        }
        const n = this._rotY(0, 1, 0, rotY)
        for (let j = 0; j < nz; j++) {
            for (let i = 0; i < nx; i++) {
                const a = grid[j][i]
                const b = grid[j][i + 1]
                const c = grid[j + 1][i + 1]
                const dd = grid[j + 1][i]
                const col = (p) => resolveColor(color, p[0], p[1], p[2], n[0], n[1], n[2])
                this._tri(a, b, c, n, n, n, col(a), col(b), col(c))
                this._tri(a, c, dd, n, n, n, col(a), col(c), col(dd))
            }
        }
    }

    /**
     * 沿 Z 轴的椭圆截面放样（机身/座舱）。
     * sections: [{ z, rx, ry, cy? }]，从机头(-Z)到机尾(+Z)。
     * colorFn(angle, z, y, x) => 颜色。
     */
    addLoft(sections, segments, colorFn) {
        const rings = sections.map((s) => {
            const ring = []
            for (let k = 0; k < segments; k++) {
                const a = (k / segments) * Math.PI * 2
                ring.push({
                    x: s.rx * Math.cos(a),
                    y: (s.cy || 0) + s.ry * Math.sin(a),
                    z: s.z,
                    a
                })
            }
            return ring
        })

        for (let i = 0; i < rings.length - 1; i++) {
            for (let k = 0; k < segments; k++) {
                const k2 = (k + 1) % segments
                const p0 = rings[i][k]
                const p1 = rings[i][k2]
                const p2 = rings[i + 1][k2]
                const p3 = rings[i + 1][k]
                const n0 = this._loftNormal(p0, sections[i])
                const n1 = this._loftNormal(p1, sections[i])
                const n2 = this._loftNormal(p2, sections[i + 1])
                const n3 = this._loftNormal(p3, sections[i + 1])
                const c0 = colorFn(p0.a, p0.z, p0.y, p0.x)
                const c1 = colorFn(p1.a, p1.z, p1.y, p1.x)
                const c2 = colorFn(p2.a, p2.z, p2.y, p2.x)
                const c3 = colorFn(p3.a, p3.z, p3.y, p3.x)
                this._tri([p0.x, p0.y, p0.z], [p1.x, p1.y, p1.z], [p2.x, p2.y, p2.z],
                    n0, n1, n2, c0, c1, c2)
                this._tri([p0.x, p0.y, p0.z], [p2.x, p2.y, p2.z], [p3.x, p3.y, p3.z],
                    n0, n2, n3, c0, c2, c3)
            }
        }

        // 前后封口
        const first = sections[0]
        const last = sections[sections.length - 1]
        const nf = [0, 0, -1]
        const nb = [0, 0, 1]
        for (let k = 0; k < segments; k++) {
            const k2 = (k + 1) % segments
            const a = rings[0][k]
            const b = rings[0][k2]
            this._tri(
                [0, first.cy || 0, first.z],
                [b.x, b.y, b.z],
                [a.x, a.y, a.z],
                nf, nf, nf,
                colorFn(0, first.z, first.cy || 0, 0),
                colorFn(b.a, b.z, b.y, b.x),
                colorFn(a.a, a.z, a.y, a.x)
            )
            const c = rings[rings.length - 1][k]
            const d = rings[rings.length - 1][k2]
            this._tri(
                [0, last.cy || 0, last.z],
                [c.x, c.y, c.z],
                [d.x, d.y, d.z],
                nb, nb, nb,
                colorFn(0, last.z, last.cy || 0, 0),
                colorFn(c.a, c.z, c.y, c.x),
                colorFn(d.a, d.z, d.y, d.x)
            )
        }
    }

    _loftNormal(p, s) {
        const nx = p.x / (s.rx * s.rx)
        const ny = (p.y - (s.cy || 0)) / (s.ry * s.ry)
        const l = Math.hypot(nx, ny) || 1
        return [nx / l, ny / l, 0]
    }

    _world(p, cx, cy, cz, rotY) {
        const r = this._rotY(p[0], p[1], p[2], rotY)
        return [r[0] + cx, r[1] + cy, r[2] + cz]
    }

    /** 输出可直接传给 addMesh 的数据 */
    build() {
        return {
            vertices: this.vertices,
            colors: this.colors,
            normals: this.normals
        }
    }
}
