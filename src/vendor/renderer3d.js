/*!
 * @vislite/renderer3d v0.1.0
 * git+https://github.com/oi-contrib/vislite-plugin-renderer3d.git
 */
(function (global, factory) {
    typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports, require('vislite')) :
    typeof define === 'function' && define.amd ? define(['exports', 'vislite'], factory) :
    (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.VISLiteRenderer3D = {}, global.VISLite));
})(this, (function (exports, vislite) { 'use strict';

    const DEG = Math.PI / 180;
    /**
     * 3D 相机
     * 球面坐标 -> 视图矩阵 / 投影矩阵 -> 屏幕坐标
     */
    class Camera3D {
        constructor(config) {
            this.width = 1;
            this.height = 1;
            this.fov = 50;
            this.near = 0.1;
            this.far = 100;
            this.projection = "perspective";
            this.orthoSize = 2.5;
            this.center = [0, 0, 0];
            this.distance = 4.2;
            this.alpha = 30;
            this.beta = 45;
            this.__matrix4 = new vislite.Matrix4();
            this.__mvp = null;
            this.__eye = [0, 0, 0];
            if (config) {
                if (config.fov !== undefined)
                    this.fov = config.fov;
                if (config.near !== undefined)
                    this.near = config.near;
                if (config.far !== undefined)
                    this.far = config.far;
                if (config.projection)
                    this.projection = config.projection;
                if (config.orthoSize !== undefined)
                    this.orthoSize = config.orthoSize;
                if (config.center)
                    this.center = [config.center[0], config.center[1], config.center[2]];
                if (config.distance !== undefined)
                    this.distance = config.distance;
                if (config.alpha !== undefined)
                    this.alpha = config.alpha;
                if (config.beta !== undefined)
                    this.beta = config.beta;
            }
        }
        // 设置视口尺寸
        setSize(width, height) {
            this.width = width;
            this.height = height;
            this.__mvp = null;
            return this;
        }
        // 计算相机位置和 MVP
        update() {
            const alpha = this.alpha * DEG;
            const beta = this.beta * DEG;
            const distance = this.distance;
            this.__eye = [
                this.center[0] + distance * Math.cos(alpha) * Math.sin(beta),
                this.center[1] + distance * Math.sin(alpha),
                this.center[2] + distance * Math.cos(alpha) * Math.cos(beta)
            ];
            const view = new vislite.Matrix4()
                .setValue()
                .lookAt(this.__eye, this.center, [0, 1, 0])
                .value();
            if (this.projection === "orthographic") {
                const aspect = this.width / (this.height || 1);
                const halfHeight = Math.max(0.0001, this.orthoSize);
                const halfWidth = halfHeight * aspect;
                const ortho = [
                    1 / halfWidth, 0, 0, 0,
                    0, 1 / halfHeight, 0, 0,
                    0, 0, -2 / (this.far - this.near), 0,
                    0, 0, -(this.far + this.near) / (this.far - this.near), 1
                ];
                this.__mvp = new vislite.Matrix4()
                    .setValue(view)
                    .multiply(ortho)
                    .value();
            }
            else {
                const aspect = this.width / (this.height || 1);
                this.__mvp = new vislite.Matrix4()
                    .setValue(view)
                    .perspective(this.fov * DEG, aspect, this.near, this.far)
                    .value();
            }
            return this;
        }
        // 相机位置
        eye() {
            if (!this.__mvp)
                this.update();
            return this.__eye;
        }
        // MVP 矩阵（列主序）
        matrix() {
            if (!this.__mvp)
                this.update();
            return this.__mvp;
        }
        // 世界坐标 -> 屏幕坐标
        project(x, y, z) {
            const mvp = this.matrix();
            const px = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
            const py = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
            const pz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
            let pw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
            if (pw === 0)
                pw = 1;
            return [
                (px / pw + 1) * 0.5 * this.width,
                (1 - (py / pw + 1) * 0.5) * this.height,
                pz / pw
            ];
        }
    }

    /**
     * 参数曲面：先把 x/z 网格映射成顶点，再按中心差分估算法线。
     * 这里只返回网格数据，写入场景由 Scene3D 负责。
     */
    function buildSurface(options) {
        const x = options.x;
        const z = options.z;
        const values = options.values;
        if (!x || !z || !values || x.length < 2 || z.length < 2) {
            throw new Error("Scene3D.addSurface: x and z need at least two coordinates.");
        }
        if (values.length !== z.length) {
            throw new Error("Scene3D.addSurface: values rows must match z.");
        }
        for (let j = 0; j < values.length; j++) {
            if (!values[j] || values[j].length !== x.length) {
                throw new Error("Scene3D.addSurface: values columns must match x.");
            }
        }
        const vertices = [];
        const normals = [];
        const colors = [];
        const fallbackColor = typeof options.color === "string" ? options.color : "#4a90d9";
        for (let j = 0; j < z.length; j++) {
            for (let i = 0; i < x.length; i++) {
                const y = values[j][i];
                vertices.push([x[i], y, z[j]]);
                // 中心差分：x 方向切线 tx，z 方向切线 tz，叉乘得到法线。
                const x0 = x[Math.max(0, i - 1)];
                const x1 = x[Math.min(x.length - 1, i + 1)];
                const z0 = z[Math.max(0, j - 1)];
                const z1 = z[Math.min(z.length - 1, j + 1)];
                const yLeft = values[j][Math.max(0, i - 1)];
                const yRight = values[j][Math.min(x.length - 1, i + 1)];
                const yPrev = values[Math.max(0, j - 1)][i];
                const yNext = values[Math.min(z.length - 1, j + 1)][i];
                const tx = [x1 - x0, yRight - yLeft, 0];
                const tz = [0, yNext - yPrev, z1 - z0];
                const nx = tz[1] * tx[2] - tz[2] * tx[1];
                const ny = tz[2] * tx[0] - tz[0] * tx[2];
                const nz = tz[0] * tx[1] - tz[1] * tx[0];
                const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                normals.push([nx / length, ny / length, nz / length]);
                if (options.colors && options.colors[j] && options.colors[j][i]) {
                    colors.push(options.colors[j][i]);
                }
                else if (typeof options.color === "function") {
                    colors.push(options.color(x[i], y, z[j]));
                }
                else {
                    colors.push(fallbackColor);
                }
            }
        }
        // 每个网格单元拆成两个三角形；顶点顺序保证法线朝外。
        const indices = [];
        for (let j = 0; j < z.length - 1; j++) {
            for (let i = 0; i < x.length - 1; i++) {
                const a = j * x.length + i;
                const b = a + 1;
                const c = a + x.length;
                const d = c + 1;
                indices.push([a, c, b], [b, c, d]);
            }
        }
        const meshVertices = [];
        const meshNormals = [];
        const meshColors = [];
        for (let i = 0; i < indices.length; i++) {
            const triangle = indices[i];
            for (let k = 0; k < 3; k++) {
                const index = triangle[k];
                meshVertices.push(vertices[index]);
                meshNormals.push(normals[index]);
                meshColors.push(colors[index]);
            }
        }
        return {
            vertices: meshVertices,
            normals: meshNormals,
            colors: meshColors,
            fallbackColor: fallbackColor
        };
    }

    /**
     * 盒子的 5 个可见面，按前、后、左、右、顶的顺序组织顶点。
     * 底面不生成，避免和地面网格重叠。
     */
    function getBoxFaces(primitive) {
        const halfWidth = primitive.width / 2;
        const halfDepth = primitive.depth / 2;
        const x0 = primitive.x - halfWidth;
        const x1 = primitive.x + halfWidth;
        const y0 = primitive.y;
        const y1 = primitive.y + primitive.height;
        const z0 = primitive.z - halfDepth;
        const z1 = primitive.z + halfDepth;
        return [
            {
                normal: [0, 1, 0],
                shade: 1,
                points: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]
            },
            {
                normal: [0, 0, 1],
                shade: 0.9,
                points: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
            },
            {
                normal: [1, 0, 0],
                shade: 0.78,
                points: [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]]
            },
            {
                normal: [-1, 0, 0],
                shade: 0.78,
                points: [[x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]]
            },
            {
                normal: [0, 0, -1],
                shade: 0.9,
                points: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]
            }
        ];
    }

    function normalizeOpacity(opacity) {
        if (opacity === undefined)
            return 1;
        if (opacity < 0)
            return 0;
        if (opacity > 1)
            return 1;
        return opacity;
    }
    function normalizePoint(point) {
        if (Array.isArray(point))
            return [point[0] || 0, point[1] || 0, point[2] || 0];
        return [point.x || 0, point.y || 0, point.z || 0];
    }
    function boundsOf(vertices) {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < vertices.length; i++) {
            const point = vertices[i];
            for (let c = 0; c < 3; c++) {
                if (point[c] < min[c])
                    min[c] = point[c];
                if (point[c] > max[c])
                    max[c] = point[c];
            }
        }
        return { min, max };
    }
    /**
     * 3D 场景：只负责收集图元，不接触 WebGL
     */
    class Scene3D {
        constructor() {
            this.primitives = [];
        }
        clear() {
            this.primitives = [];
            return this;
        }
        addBox(options) {
            this.primitives.push({
                kind: "box",
                x: options.x || 0,
                y: options.y || 0,
                z: options.z || 0,
                width: options.width === undefined ? 1 : options.width,
                height: options.height === undefined ? 1 : options.height,
                depth: options.depth === undefined ? 1 : options.depth,
                color: options.texture ? "#ffffff" : (options.color || "#4a90d9"),
                size: 0,
                texture: options.texture,
                opacity: normalizeOpacity(options.opacity),
                seriesIndex: options.seriesIndex,
                dataIndex: options.dataIndex,
                userData: options.userData
            });
            return this;
        }
        addPoint(options) {
            this.primitives.push({
                kind: "point",
                x: options.x || 0,
                y: options.y || 0,
                z: options.z || 0,
                width: 0,
                height: 0,
                depth: 0,
                color: options.color || "#ffffff",
                size: options.size === undefined ? 10 : options.size,
                opacity: normalizeOpacity(options.opacity),
                seriesIndex: options.seriesIndex,
                dataIndex: options.dataIndex,
                userData: options.userData
            });
            return this;
        }
        addLine(options) {
            if (!options.points || options.points.length < 2) {
                throw new Error("Scene3D.addLine: at least two points are required.");
            }
            const points = options.points.map(normalizePoint);
            const color = options.color || "#4a90d9";
            const colors = options.colors && options.colors.length === points.length
                ? options.colors.slice()
                : points.map(function () { return color; });
            this.primitives.push({
                kind: "line",
                points: points,
                colors: colors,
                color: color,
                opacity: normalizeOpacity(options.opacity),
                seriesIndex: options.seriesIndex,
                dataIndex: options.dataIndex,
                userData: options.userData
            });
            return this;
        }
        addMesh(options) {
            if (!options.vertices || options.vertices.length === 0 || options.vertices.length % 3 !== 0) {
                throw new Error("Scene3D.addMesh: vertices must contain groups of three.");
            }
            const vertices = options.vertices.map(function (point) {
                return [point[0] || 0, point[1] || 0, point[2] || 0];
            });
            const color = options.texture ? "#ffffff" : (options.color || "#4a90d9");
            const colors = options.colors && options.colors.length === vertices.length
                ? options.colors.slice()
                : vertices.map(function () { return color; });
            const normals = options.normals && options.normals.length === vertices.length
                ? options.normals.map(function (normal) {
                    return [normal[0] || 0, normal[1] || 0, normal[2] || 0];
                })
                : null;
            const uvs = options.uvs && options.uvs.length === vertices.length
                ? options.uvs.map(function (uv) { return [uv[0] || 0, uv[1] || 0]; })
                : null;
            if (options.texture && !uvs) {
                throw new Error("Scene3D.addMesh: uvs must match vertices when texture is provided.");
            }
            this.primitives.push({
                kind: "mesh",
                vertices: vertices,
                bounds: boundsOf(vertices),
                colors: colors,
                normals: normals,
                uvs: uvs,
                texture: options.texture,
                wireframe: options.wireframe === true,
                // M65 补丁：unlit=true 时三角形走 shader 的“跳过 Lambert”直通分支，
                // 光照完全由应用层（PlaneLighting）计算，避免与渲染器全局光照叠加。
                unlit: options.unlit === true,
                color: color,
                opacity: normalizeOpacity(options.opacity),
                seriesIndex: options.seriesIndex,
                dataIndex: options.dataIndex,
                userData: options.userData
            });
            return this;
        }
        addSurface(options) {
            const mesh = buildSurface(options);
            this.primitives.push({
                kind: "mesh",
                vertices: mesh.vertices,
                bounds: boundsOf(mesh.vertices),
                colors: mesh.colors,
                normals: mesh.normals,
                uvs: null,
                wireframe: options.wireframe === true,
                color: mesh.fallbackColor,
                opacity: normalizeOpacity(options.opacity),
                seriesIndex: options.seriesIndex,
                dataIndex: options.dataIndex,
                userData: options.userData
            });
            return this;
        }
        // 盒子的 5 个可见面，按前、后、左、右、顶的顺序组织顶点
        getBoxFaces(primitive) {
            return getBoxFaces(primitive);
        }
    }

    function normalizeAxis(axis = {}) {
        let min = axis.min === undefined ? -1 : axis.min;
        let max = axis.max === undefined ? 1 : axis.max;
        if (min > max) {
            const temp = min;
            min = max;
            max = temp;
        }
        if (min === max)
            max = min + 1;
        let ticks;
        if (Array.isArray(axis.ticks)) {
            ticks = axis.ticks.slice();
        }
        else {
            const count = Math.max(2, Math.floor(axis.ticks === undefined ? 5 : axis.ticks));
            ticks = [];
            for (let i = 0; i < count; i++) {
                ticks.push(min + (max - min) * i / (count - 1));
            }
        }
        return {
            min: min,
            max: max,
            ticks: ticks,
            label: axis.label,
            showLabels: axis.showLabels !== false,
            formatter: axis.formatter
        };
    }
    function formatTick(axis, value) {
        if (axis.formatter)
            return axis.formatter(value);
        const rounded = Math.round(value * 100) / 100;
        return String(rounded);
    }
    function line(points, color) {
        return { points: points, color: color, userData: { __axes: true } };
    }
    /**
     * 坐标轴只生成折线，文字交给 DOM overlay。
     * 这样文字始终是清晰的 2D 文本，缩放时也不用重建纹理。
     */
    function buildAxes(options = {}) {
        const x = normalizeAxis(options.x);
        const y = normalizeAxis(options.y);
        const z = normalizeAxis(options.z);
        const color = options.color || "#8b98ab";
        const gridColor = options.gridColor || "rgba(148, 163, 184, 0.22)";
        const showGrid = options.showGrid !== false;
        const showTicks = options.showTicks !== false;
        const showLabels = options.showLabels !== false;
        const lines = [];
        const labels = [];
        const tickSize = 0.035;
        // 三条主轴从同一起点出发；网格铺在 Y 最小值平面。
        lines.push(line([[x.min, y.min, z.min], [x.max, y.min, z.min]], color));
        lines.push(line([[x.min, y.min, z.min], [x.min, y.max, z.min]], color));
        lines.push(line([[x.min, y.min, z.min], [x.min, y.min, z.max]], color));
        if (showGrid) {
            for (let i = 1; i < x.ticks.length - 1; i++) {
                lines.push(line([[x.ticks[i], y.min, z.min], [x.ticks[i], y.min, z.max]], gridColor));
            }
            for (let i = 1; i < z.ticks.length - 1; i++) {
                lines.push(line([[x.min, y.min, z.ticks[i]], [x.max, y.min, z.ticks[i]]], gridColor));
            }
        }
        for (let i = 0; i < x.ticks.length; i++) {
            const tick = x.ticks[i];
            if (showTicks) {
                lines.push(line([[tick, y.min, z.min], [tick, y.min + tickSize, z.min]], color));
            }
            if (showLabels && x.showLabels) {
                labels.push({
                    key: "x-" + i,
                    text: formatTick(x, tick),
                    position: [tick, y.min - 0.075, z.min],
                    kind: "tick"
                });
            }
        }
        for (let i = 0; i < y.ticks.length; i++) {
            const tick = y.ticks[i];
            if (showTicks) {
                lines.push(line([[x.min, tick, z.min], [x.min + tickSize, tick, z.min]], color));
            }
            if (showLabels && y.showLabels) {
                labels.push({
                    key: "y-" + i,
                    text: formatTick(y, tick),
                    position: [x.min - 0.075, tick, z.min],
                    kind: "tick"
                });
            }
        }
        for (let i = 0; i < z.ticks.length; i++) {
            const tick = z.ticks[i];
            if (showTicks) {
                lines.push(line([[x.min, y.min, tick], [x.min + tickSize, y.min, tick]], color));
            }
            if (showLabels && z.showLabels) {
                labels.push({
                    key: "z-" + i,
                    text: formatTick(z, tick),
                    position: [x.min - 0.075, y.min, tick],
                    kind: "tick"
                });
            }
        }
        if (showLabels) {
            // 轴名放在最后一个刻度之外，避免和 max 刻度文字叠在一起。
            const padX = Math.max(0.3, (x.max - x.min) * 0.12);
            const padY = Math.max(0.25, (y.max - y.min) * 0.08);
            const padZ = Math.max(0.25, (z.max - z.min) * 0.08);
            if (x.label)
                labels.push({ key: "x-name", text: x.label, position: [x.max + padX, y.min, z.min], kind: "name" });
            if (y.label)
                labels.push({ key: "y-name", text: y.label, position: [x.min - padY * 1.2, y.max + padY * 1.4, z.min], kind: "name" });
            if (z.label)
                labels.push({ key: "z-name", text: z.label, position: [x.min - padZ, y.min, z.max], kind: "name" });
        }
        return {
            lines: lines,
            labels: labels,
            range: {
                x: [x.min, x.max],
                y: [y.min, y.max],
                z: [z.min, z.max]
            }
        };
    }

    const EPSILON = 1e-7;
    const TARGET_EPSILON = 1e-5;
    function subtract(a, b) {
        return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    }
    function cross(a, b) {
        return [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]
        ];
    }
    function dot(a, b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }
    /**
     * 线段 eye -> target 是否在三棱面之前穿过三角形。
     * t 小于 1 表示交点在目标之前；目标本身落在表面时不算遮挡，避免文字贴面闪烁。
     */
    function segmentHitsTriangle(eye, target, a, b, c) {
        const direction = subtract(target, eye);
        const edge1 = subtract(b, a);
        const edge2 = subtract(c, a);
        const pvec = cross(direction, edge2);
        const det = dot(edge1, pvec);
        if (Math.abs(det) < EPSILON)
            return false;
        const tvec = subtract(eye, a);
        const u = dot(tvec, pvec) / det;
        if (u < 0 || u > 1)
            return false;
        const qvec = cross(tvec, edge1);
        const v = dot(direction, qvec) / det;
        if (v < 0 || u + v > 1)
            return false;
        const t = dot(edge2, qvec) / det;
        return t > TARGET_EPSILON && t < 1 - TARGET_EPSILON;
    }
    /** 线段与轴对齐包围盒是否相交，用于在逐三角形测试前快速剔除。 */
    function segmentHitsBounds(eye, target, min, max) {
        const direction = subtract(target, eye);
        let tMin = 0;
        let tMax = 1;
        for (let axis = 0; axis < 3; axis += 1) {
            const origin = eye[axis];
            const delta = direction[axis];
            if (Math.abs(delta) < EPSILON) {
                if (origin < min[axis] || origin > max[axis])
                    return false;
                continue;
            }
            let t1 = (min[axis] - origin) / delta;
            let t2 = (max[axis] - origin) / delta;
            if (t1 > t2) {
                const swap = t1;
                t1 = t2;
                t2 = swap;
            }
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax)
                return false;
        }
        return true;
    }
    function meshBounds(primitive) {
        if (primitive.kind !== "mesh")
            return null;
        if (primitive.bounds)
            return primitive.bounds;
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < primitive.vertices.length; i++) {
            const point = primitive.vertices[i];
            for (let axis = 0; axis < 3; axis += 1) {
                min[axis] = Math.min(min[axis], point[axis]);
                max[axis] = Math.max(max[axis], point[axis]);
            }
        }
        return Number.isFinite(min[0]) ? { min, max } : null;
    }
    function boxTriangles(primitive) {
        if (primitive.kind !== "box")
            return [];
        const halfWidth = primitive.width / 2;
        const halfDepth = primitive.depth / 2;
        const x0 = primitive.x - halfWidth;
        const x1 = primitive.x + halfWidth;
        const y0 = primitive.y;
        const y1 = primitive.y + primitive.height;
        const z0 = primitive.z - halfDepth;
        const z1 = primitive.z + halfDepth;
        const corners = [
            [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
            [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
        ];
        const indices = [
            0, 1, 2, 0, 2, 3,
            4, 6, 5, 4, 7, 6,
            0, 4, 5, 0, 5, 1,
            1, 5, 6, 1, 6, 2,
            2, 6, 7, 2, 7, 3,
            3, 7, 4, 3, 4, 0
        ];
        const triangles = [];
        for (let i = 0; i < indices.length; i += 3) {
            triangles.push([corners[indices[i]], corners[indices[i + 1]], corners[indices[i + 2]]]);
        }
        return triangles;
    }
    /**
     * 判断世界坐标 target 是否被不透明网格/柱体挡住。
     * 只用于坐标轴文字等 DOM overlay：线框、点、线不参与遮挡。
     */
    function isPointOccluded(scene, eye, target) {
        for (let i = 0; i < scene.primitives.length; i++) {
            const primitive = scene.primitives[i];
            if (primitive.opacity < 0.35)
                continue;
            if (primitive.kind === "mesh" && primitive.wireframe)
                continue;
            if (primitive.kind === "box") {
                const bounds = {
                    min: [
                        primitive.x - primitive.width / 2,
                        primitive.y,
                        primitive.z - primitive.depth / 2
                    ],
                    max: [
                        primitive.x + primitive.width / 2,
                        primitive.y + primitive.height,
                        primitive.z + primitive.depth / 2
                    ]
                };
                if (!segmentHitsBounds(eye, target, bounds.min, bounds.max))
                    continue;
                const triangles = boxTriangles(primitive);
                for (let k = 0; k < triangles.length; k++) {
                    if (segmentHitsTriangle(eye, target, triangles[k][0], triangles[k][1], triangles[k][2]))
                        return true;
                }
            }
            else if (primitive.kind === "mesh") {
                const bounds = meshBounds(primitive);
                if (!bounds || !segmentHitsBounds(eye, target, bounds.min, bounds.max))
                    continue;
                for (let k = 0; k + 2 < primitive.vertices.length; k += 3) {
                    const a = primitive.vertices[k];
                    const b = primitive.vertices[k + 1];
                    const c = primitive.vertices[k + 2];
                    if (segmentHitsTriangle(eye, target, a, b, c))
                        return true;
                }
            }
        }
        return false;
    }

    /**
     * 坐标轴文字层：WebGL 不生成文字纹理，改用绝对定位的 DOM span。
     * 每个 frame 根据世界坐标投影更新 left/top，保持文字清晰。
     */
    class AxesOverlay {
        constructor(el, width, height) {
            this.overlay = null;
            this.__width = 1;
            this.__height = 1;
            this.__labels = [];
            this.__style = { color: "#aeb9c8", fontSize: 11 };
            this.el = el;
            this.__width = width;
            this.__height = height;
        }
        setLabels(labels, style) {
            this.__labels = labels;
            this.__style = style;
            this.ensure();
            if (this.overlay)
                this.overlay.innerHTML = "";
        }
        clear() {
            this.__labels = [];
            if (this.overlay)
                this.overlay.innerHTML = "";
        }
        resize(width, height) {
            this.__width = width;
            this.__height = height;
            if (this.overlay) {
                this.overlay.style.width = width + "px";
                this.overlay.style.height = height + "px";
            }
        }
        update(camera, scene) {
            const overlay = this.overlay;
            if (!overlay || this.__labels.length === 0)
                return;
            const eye = scene ? camera.eye() : null;
            while (overlay.children.length < this.__labels.length) {
                const label = document.createElement("span");
                label.style.position = "absolute";
                label.style.left = "0";
                label.style.top = "0";
                label.style.whiteSpace = "nowrap";
                label.style.pointerEvents = "none";
                label.style.textShadow = "0 1px 2px rgba(0, 0, 0, .65)";
                overlay.appendChild(label);
            }
            for (let i = 0; i < this.__labels.length; i++) {
                const item = this.__labels[i];
                const node = overlay.children[i];
                node.textContent = item.text;
                node.style.font = (item.kind === "name" ? "600 " : "500 ") +
                    (this.__style.fontSize + (item.kind === "name" ? 1 : 0)) +
                    "px/1.2 -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif";
                node.style.color = item.kind === "name" ? "#e2e8f0" : this.__style.color;
                const point = camera.project(item.position[0], item.position[1], item.position[2]);
                if (point[2] < -1 || point[2] > 1 ||
                    point[0] < -24 || point[0] > this.__width + 24 ||
                    point[1] < -24 || point[1] > this.__height + 24) {
                    node.style.display = "none";
                    continue;
                }
                // 文字层始终在画布上方；被不透明模型挡住的刻度要按深度主动隐藏。
                if (eye && isPointOccluded(scene, eye, item.position)) {
                    node.style.display = "none";
                    continue;
                }
                node.style.display = "block";
                node.style.left = point[0] + "px";
                node.style.top = point[1] + "px";
                node.style.transform = "translate(-50%, -50%)";
            }
        }
        dispose() {
            if (this.overlay && this.overlay.parentNode) {
                this.overlay.parentNode.removeChild(this.overlay);
            }
            this.overlay = null;
            this.__labels = [];
        }
        ensure() {
            if (this.overlay)
                return;
            try {
                if (typeof window !== "undefined" && window.getComputedStyle &&
                    window.getComputedStyle(this.el).position === "static") {
                    this.el.style.position = "relative";
                }
            }
            catch (e) {
                // 测试或自定义挂载点没有布局信息，不影响 overlay 创建。
            }
            const overlay = document.createElement("div");
            overlay.setAttribute("aria-hidden", "true");
            overlay.style.position = "absolute";
            overlay.style.left = "0";
            overlay.style.top = "0";
            overlay.style.width = this.__width + "px";
            overlay.style.height = this.__height + "px";
            overlay.style.pointerEvents = "none";
            overlay.style.overflow = "hidden";
            overlay.style.zIndex = "10";
            this.el.appendChild(overlay);
            this.overlay = overlay;
        }
    }

    const COLOR_NAMES = {
        black: "#000000",
        white: "#ffffff",
        red: "#ff0000",
        green: "#008000",
        blue: "#0000ff",
        yellow: "#ffff00",
        orange: "#ffa500",
        gray: "#808080",
        grey: "#808080"
    };
    function clamp(value) {
        if (value < 0)
            return 0;
        if (value > 255)
            return 255;
        return Math.round(value);
    }
    /**
     * 颜色解析：支持 #rgb / #rgba / #rrggbb / #rrggbbaa / rgb() / rgba() / 少量常用关键字
     * 返回 [r, g, b, a]，分量范围 0-255；解析失败回退黑色。
     */
    function parseColor(color) {
        // M65 补丁：支持数值数组 [r,g,b] / [r,g,b,a]（0-255，兼容 0-1 浮点），
        // 供应用层每帧写入 CPU 光照后的顶点色，避免字符串拼接。
        if (Array.isArray(color)) {
            const norm = function (v) {
                const n = Number(v);
                if (!isFinite(n)) return 0;
                return n <= 1 ? Math.round(n * 255) : Math.round(n);
            };
            const r = clamp(norm(color[0]));
            const g = clamp(norm(color[1]));
            const b = clamp(norm(color[2]));
            const a = color.length >= 4 ? clamp(norm(color[3])) : 255;
            return [r, g, b, a];
        }
        if (!color)
            return [0, 0, 0, 255];
        let value = String(color).trim().toLowerCase();
        if (COLOR_NAMES[value])
            value = COLOR_NAMES[value];
        if (value.charAt(0) === "#") {
            const hex = value.slice(1);
            const parse = function (value) {
                const result = parseInt(value, 16);
                return isNaN(result) ? 0 : result;
            };
            if (hex.length === 3 || hex.length === 4) {
                const r = parse(hex.charAt(0) + hex.charAt(0));
                const g = parse(hex.charAt(1) + hex.charAt(1));
                const b = parse(hex.charAt(2) + hex.charAt(2));
                if (isNaN(r) || isNaN(g) || isNaN(b))
                    return [0, 0, 0, 255];
                const a = hex.length === 4
                    ? parse(hex.charAt(3) + hex.charAt(3))
                    : 255;
                return [r, g, b, a];
            }
            if (hex.length === 6 || hex.length === 8) {
                const r = parse(hex.slice(0, 2));
                const g = parse(hex.slice(2, 4));
                const b = parse(hex.slice(4, 6));
                if (isNaN(r) || isNaN(g) || isNaN(b))
                    return [0, 0, 0, 255];
                const a = hex.length === 8
                    ? parse(hex.slice(6, 8))
                    : 255;
                return [r, g, b, a];
            }
            return [0, 0, 0, 255];
        }
        const match = value.match(/^rgba?\(([^)]+)\)$/);
        if (match) {
            const parts = match[1].split(",");
            if (parts.length >= 3) {
                const alpha = parts.length >= 4
                    ? clamp(parseFloat(parts[3]) * 255)
                    : 255;
                return [
                    clamp(parseFloat(parts[0])),
                    clamp(parseFloat(parts[1])),
                    clamp(parseFloat(parts[2])),
                    alpha
                ];
            }
        }
        return [0, 0, 0, 255];
    }

    /** 交错缓冲的 float 数：position(3) + normal(3) + color(4) + size(1)。 */
    const VERTEX_STRIDE = 11;
    function pushVertex$1(target, point, normal, rgba, opacity, size) {
        target.push(point[0], point[1], point[2], normal[0], normal[1], normal[2], rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, (rgba[3] / 255) * opacity, size);
    }
    function pushMesh(primitive, triangles, lines, size) {
        if (primitive.kind !== "mesh")
            return { triangles: 0, lines: 0 };
        let triangleCount = 0;
        let lineCount = 0;
        for (let v = 0; v < primitive.vertices.length; v += 3) {
            const p0 = primitive.vertices[v];
            const p1 = primitive.vertices[v + 1];
            const p2 = primitive.vertices[v + 2];
            if (!p0 || !p1 || !p2)
                break;
            // 没有显式法线时，用三角面绕序计算；线框和面共用同一组顶点。
            let faceNormal = [0, 1, 0];
            if (!primitive.normals) {
                const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
                const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
                const nx = ay * bz - az * by;
                const ny = az * bx - ax * bz;
                const nz = ax * by - ay * bx;
                const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                faceNormal = [nx / length, ny / length, nz / length];
            }
            const pointsOfTriangle = [p0, p1, p2];
            // M65：unlit 网格用负数 size，fragment 着色器据此跳过 Lambert，直接输出顶点色。
            const triSize = primitive.unlit ? -1 : size;
            for (let k = 0; k < 3; k++) {
                const normal = primitive.normals ? primitive.normals[v + k] : faceNormal;
                const rgba = parseColor(primitive.colors[v + k] || primitive.color);
                pushVertex$1(triangles, pointsOfTriangle[k], normal || faceNormal, rgba, primitive.opacity, triSize);
                triangleCount++;
            }
            if (primitive.wireframe) {
                const edges = [[0, 1], [1, 2], [2, 0]];
                for (let e = 0; e < edges.length; e++) {
                    const a = pointsOfTriangle[edges[e][0]];
                    const b = pointsOfTriangle[edges[e][1]];
                    const rgbaA = parseColor(primitive.colors[v + edges[e][0]] || primitive.color);
                    const rgbaB = parseColor(primitive.colors[v + edges[e][1]] || primitive.color);
                    // size < 0 表示线：片段着色器跳过光照。
                    pushVertex$1(lines, a, [0, 1, 0], rgbaA, primitive.opacity, -1);
                    pushVertex$1(lines, b, [0, 1, 0], rgbaB, primitive.opacity, -1);
                    lineCount += 2;
                }
            }
        }
        return { triangles: triangleCount, lines: lineCount };
    }
    /**
     * 把场景拆成三段连续顶点：三角形 -> 线 -> 点。
     * WebGL 只认连续区间，这样业务侧可以任意交替 addBox/addLine/addPoint。
     */
    function buildVertexData(scene, skipTextured = false) {
        const triangles = [];
        const lines = [];
        const points = [];
        let triangleCount = 0;
        let lineCount = 0;
        let pointCount = 0;
        for (let i = 0; i < scene.primitives.length; i++) {
            const primitive = scene.primitives[i];
            if (skipTextured && (primitive.kind === "box" || primitive.kind === "mesh") && primitive.texture)
                continue;
            if (primitive.kind === "box" && primitive.height > 0) {
                const rgba = parseColor(primitive.color);
                const faces = scene.getBoxFaces(primitive);
                for (let f = 0; f < faces.length; f++) {
                    const face = faces[f];
                    const indices = [0, 1, 2, 0, 2, 3];
                    for (let t = 0; t < indices.length; t++) {
                        pushVertex$1(triangles, face.points[indices[t]], face.normal, rgba, primitive.opacity, 0);
                        triangleCount++;
                    }
                }
            }
            else if (primitive.kind === "mesh") {
                const counts = pushMesh(primitive, triangles, lines, 0);
                triangleCount += counts.triangles;
                lineCount += counts.lines;
            }
            else if (primitive.kind === "line") {
                for (let p = 0; p < primitive.points.length - 1; p++) {
                    const a = primitive.points[p];
                    const b = primitive.points[p + 1];
                    const rgbaA = parseColor(primitive.colors[p] || primitive.color);
                    const rgbaB = parseColor(primitive.colors[p + 1] || primitive.color);
                    pushVertex$1(lines, a, [0, 1, 0], rgbaA, primitive.opacity, -1);
                    pushVertex$1(lines, b, [0, 1, 0], rgbaB, primitive.opacity, -1);
                    lineCount += 2;
                }
            }
            else if (primitive.kind === "point" && primitive.size > 0) {
                const rgba = parseColor(primitive.color);
                pushVertex$1(points, [primitive.x, primitive.y, primitive.z], [0, 0, 0], rgba, primitive.opacity, primitive.size);
                pointCount++;
            }
        }
        return {
            data: triangles.concat(lines, points),
            triangleCount,
            lineCount,
            pointCount
        };
    }

    /**
     * 顶点布局：position(3) + normal(3) + color(4) + size(1) = 11 floats。
     * aSize 同时承担“图元类型”标记：
     *   正数 -> 散点，按 gl_PointCoord 裁圆；
     *   0    -> 三角形，参与漫反射；
     *   负数 -> 线，跳过光照，直接输出顶点色。
     */
    const VERTEX_SHADER = [
        "attribute vec3 aPosition;",
        "attribute vec3 aNormal;",
        "attribute vec4 aColor;",
        "attribute float aSize;",
        "uniform mat4 uMvp;",
        "uniform float uPointScale;",
        "varying vec3 vNormal;",
        "varying vec4 vColor;",
        "varying float vPointSize;",
        "void main(){",
        "  gl_Position = uMvp * vec4(aPosition, 1.0);",
        "  gl_PointSize = aSize * uPointScale;",
        "  vNormal = aNormal;",
        "  vColor = aColor;",
        "  vPointSize = aSize;",
        "}"
    ].join("\n");
    const FRAGMENT_SHADER = [
        "precision mediump float;",
        "varying vec3 vNormal;",
        "varying vec4 vColor;",
        "varying float vPointSize;",
        "uniform vec3 uLight;",
        "uniform vec3 uLightColor;",
        "uniform float uAmbient;",
        "uniform float uLightIntensity;",
        "void main(){",
        "  vec3 color = vColor.rgb;",
        "  float alpha = vColor.a;",
        "  if(vPointSize > 0.0){",
        "    float distanceToCenter = length(gl_PointCoord - vec2(0.5));",
        "    if(distanceToCenter > 0.5) discard;",
        "    alpha *= 1.0 - smoothstep(0.46, 0.5, distanceToCenter);",
        "  } else if(vPointSize == 0.0){",
        "    // abs() 让网格/曲面的背面也有光照，避免绕序不同时整块变黑。",
        "    float diffuse = abs(dot(normalize(vNormal), normalize(uLight)));",
        "    color = vColor.rgb * (uAmbient + (1.0 - uAmbient) * diffuse * uLightIntensity * uLightColor);",
        "  }",
        "  gl_FragColor = vec4(color, alpha);",
        "}"
    ].join("\n");

    /**
     * WebGL 批次：所有图元共享一个交错缓冲，按三角形/线/点三段绘制。
     * Renderer3D 只负责场景与交互，这里只关心 GL 资源和 draw call。
     */
    class WebGLBatch {
        constructor(gl) {
            this.__shader = null;
            this.__buffer = null;
            this.gl = gl;
            this.__shader = new vislite.Shader(gl).compile(VERTEX_SHADER, FRAGMENT_SHADER);
            this.__buffer = new vislite.Buffer(gl);
            gl.enable(gl.DEPTH_TEST);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.clearColor(0, 0, 0, 0);
        }
        render(scene, camera, light, dpr) {
            const gl = this.gl;
            if (!this.__shader || !this.__buffer)
                return;
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            camera.update();
            const vertexData = buildVertexData(scene, true);
            if (vertexData.triangleCount + vertexData.lineCount + vertexData.pointCount > 0) {
                this.__buffer.use().write(new Float32Array(vertexData.data), gl.DYNAMIC_DRAW);
                this.__shader.use();
                const aPosition = this.__shader.attribute("aPosition");
                const aNormal = this.__shader.attribute("aNormal");
                const aColor = this.__shader.attribute("aColor");
                const aSize = this.__shader.attribute("aSize");
                this.__buffer.divide(aPosition, 3, VERTEX_STRIDE, 0);
                this.__buffer.divide(aNormal, 3, VERTEX_STRIDE, 3);
                this.__buffer.divide(aColor, 4, VERTEX_STRIDE, 6);
                this.__buffer.divide(aSize, 1, VERTEX_STRIDE, 10);
                const direction = light.direction || [0.4, 0.75, 0.5];
                const color = light.color || [1, 1, 1];
                this.__shader
                    .matrix4("uMvp", camera.matrix())
                    .vec3("uLight", direction[0], direction[1], direction[2])
                    .vec3("uLightColor", color[0], color[1], color[2])
                    .float("uAmbient", light.ambient)
                    .float("uLightIntensity", light.intensity)
                    .float("uPointScale", dpr);
                let offset = 0;
                if (vertexData.triangleCount > 0) {
                    gl.drawArrays(gl.TRIANGLES, offset, vertexData.triangleCount);
                    offset += vertexData.triangleCount;
                }
                if (vertexData.lineCount > 0) {
                    gl.drawArrays(gl.LINES, offset, vertexData.lineCount);
                    offset += vertexData.lineCount;
                }
                if (vertexData.pointCount > 0) {
                    gl.drawArrays(gl.POINTS, offset, vertexData.pointCount);
                }
            }
        }
        dispose() {
            if (this.__shader)
                this.__shader.destroy();
            if (this.__buffer)
                this.__buffer.dispose();
            this.__shader = null;
            this.__buffer = null;
        }
    }

    /**
     * 贴图批次专用着色器。
     * 顶点布局：position(3) + normal(3) + color(4) + size(1) + uv(2) = 13 floats。
     * 贴图三角形不做 point/line 分支，统一按纹理 + 顶点色 + 漫反射输出。
     */
    const TEXTURE_VERTEX_SHADER = [
        "attribute vec3 aPosition;",
        "attribute vec3 aNormal;",
        "attribute vec4 aColor;",
        "attribute vec2 aUv;",
        "uniform mat4 uMvp;",
        "varying vec3 vNormal;",
        "varying vec4 vColor;",
        "varying vec2 vUv;",
        "void main(){",
        "  gl_Position = uMvp * vec4(aPosition, 1.0);",
        "  vNormal = aNormal;",
        "  vColor = aColor;",
        "  vUv = aUv;",
        "}"
    ].join("\n");
    const TEXTURE_FRAGMENT_SHADER = [
        "precision mediump float;",
        "varying vec3 vNormal;",
        "varying vec4 vColor;",
        "varying vec2 vUv;",
        "uniform sampler2D uTexture;",
        "uniform vec3 uLight;",
        "uniform vec3 uLightColor;",
        "uniform float uAmbient;",
        "uniform float uLightIntensity;",
        "void main(){",
        "  float diffuse = abs(dot(normalize(vNormal), normalize(uLight)));",
        "  vec4 texel = texture2D(uTexture, vUv);",
        "  vec3 color = vColor.rgb * texel.rgb * (uAmbient + (1.0 - uAmbient) * diffuse * uLightIntensity * uLightColor);",
        "  gl_FragColor = vec4(color, vColor.a * texel.a);",
        "}"
    ].join("\n");

    /** 贴图顶点：position(3) + normal(3) + color(4) + size(1) + uv(2)。 */
    const TEXTURE_STRIDE = 13;
    const textures = new WeakMap();
    function isPowerOfTwo(value) {
        return value > 0 && (value & (value - 1)) === 0;
    }
    function nextPowerOfTwo(value) {
        let size = 1;
        while (size < value)
            size *= 2;
        return size;
    }
    function uploadSource(image) {
        const width = image.width;
        const height = image.height;
        if (!width || !height || (isPowerOfTwo(width) && isPowerOfTwo(height)))
            return image;
        // WebGL1 的 REPEAT 只对 2 的幂纹理有效；地面图 168×168 先补到 256×256。
        const canvas = document.createElement("canvas");
        canvas.width = nextPowerOfTwo(width);
        canvas.height = nextPowerOfTwo(height);
        const context = canvas.getContext("2d");
        if (!context)
            return image;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas;
    }
    function getTexture(gl, image) {
        const cached = textures.get(image);
        if (cached) {
            gl.bindTexture(gl.TEXTURE_2D, cached);
            return cached;
        }
        const texture = gl.createTexture();
        if (!texture)
            return null;
        try {
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource(image));
            // 允许地面等大面积平面用大于 1 的 UV 平铺。
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        }
        catch (error) {
            gl.deleteTexture(texture);
            return null;
        }
        textures.set(image, texture);
        return texture;
    }
    function pushVertex(target, point, normal, rgba, opacity, uv) {
        target.push(point[0], point[1], point[2], normal[0], normal[1], normal[2], rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, rgba[3] / 255 * opacity, 0, uv[0], uv[1]);
    }
    function buildBoxData(scene, primitive) {
        const data = [];
        const rgba = parseColor(primitive.color);
        const faces = scene.getBoxFaces(primitive);
        const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
        const indices = [0, 1, 2, 0, 2, 3];
        for (let f = 0; f < faces.length; f++) {
            const face = faces[f];
            for (let i = 0; i < indices.length; i++) {
                pushVertex(data, face.points[indices[i]], face.normal, rgba, primitive.opacity, uv[indices[i]]);
            }
        }
        return { data: data, count: data.length / TEXTURE_STRIDE };
    }
    function buildMeshData(primitive) {
        const data = [];
        const vertices = primitive.vertices;
        const uvs = primitive.uvs || [];
        let count = 0;
        for (let v = 0; v < vertices.length; v += 3) {
            const p0 = vertices[v];
            const p1 = vertices[v + 1];
            const p2 = vertices[v + 2];
            if (!p0 || !p1 || !p2)
                break;
            let faceNormal = [0, 1, 0];
            if (!primitive.normals) {
                const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
                const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
                const nx = ay * bz - az * by;
                const ny = az * bx - ax * bz;
                const nz = ax * by - ay * bx;
                const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                faceNormal = [nx / length, ny / length, nz / length];
            }
            const points = [p0, p1, p2];
            for (let k = 0; k < 3; k++) {
                const normal = primitive.normals ? primitive.normals[v + k] : faceNormal;
                const rgba = parseColor(primitive.colors[v + k] || primitive.color);
                pushVertex(data, points[k], normal || faceNormal, rgba, primitive.opacity, uvs[v + k] || [0, 0]);
                count++;
            }
        }
        return { data: data, count: count };
    }
    /**
     * 带贴图的图元按纹理逐次 draw。纹理数量通常很少，机房这类小场景
     * 用逐图元 draw 换取实现简单，也避免为一个批次引入多纹理槽位。
     */
    class TexturedBatch {
        constructor(gl) {
            this.__shader = null;
            this.__buffer = null;
            this.gl = gl;
            this.__shader = new vislite.Shader(gl).compile(TEXTURE_VERTEX_SHADER, TEXTURE_FRAGMENT_SHADER);
            this.__buffer = new vislite.Buffer(gl);
        }
        render(scene, camera, light) {
            const gl = this.gl;
            if (!this.__shader || !this.__buffer)
                return;
            camera.update();
            this.__shader.use();
            const direction = light.direction || [0.4, 0.75, 0.5];
            const color = light.color || [1, 1, 1];
            this.__shader
                .matrix4("uMvp", camera.matrix())
                .vec3("uLight", direction[0], direction[1], direction[2])
                .vec3("uLightColor", color[0], color[1], color[2])
                .float("uAmbient", light.ambient)
                .float("uLightIntensity", light.intensity)
                .int("uTexture", 0);
            for (let i = 0; i < scene.primitives.length; i++) {
                const primitive = scene.primitives[i];
                if (primitive.kind !== "box" && primitive.kind !== "mesh")
                    continue;
                if (!primitive.texture)
                    continue;
                let result = null;
                if (primitive.kind === "box" && primitive.height > 0) {
                    result = buildBoxData(scene, primitive);
                }
                else if (primitive.kind === "mesh") {
                    result = buildMeshData(primitive);
                }
                if (!result || result.count === 0)
                    continue;
                const texture = getTexture(gl, primitive.texture);
                if (!texture)
                    continue;
                this.__buffer.use().write(new Float32Array(result.data), gl.DYNAMIC_DRAW);
                const aPosition = this.__shader.attribute("aPosition");
                const aNormal = this.__shader.attribute("aNormal");
                const aColor = this.__shader.attribute("aColor");
                const aUv = this.__shader.attribute("aUv");
                this.__buffer.divide(aPosition, 3, TEXTURE_STRIDE, 0);
                this.__buffer.divide(aNormal, 3, TEXTURE_STRIDE, 3);
                this.__buffer.divide(aColor, 4, TEXTURE_STRIDE, 6);
                this.__buffer.divide(aUv, 2, TEXTURE_STRIDE, 11);
                gl.drawArrays(gl.TRIANGLES, 0, result.count);
            }
        }
        dispose() {
            if (this.__shader)
                this.__shader.destroy();
            if (this.__buffer)
                this.__buffer.dispose();
            this.__shader = null;
            this.__buffer = null;
        }
    }

    /** 投影后的 8 个角点取凸包，斜视角下比轴对齐包围盒更准确。 */
    function convexHull(points) {
        if (points.length <= 3)
            return points;
        const sorted = points.slice().sort(function (a, b) {
            return a[0] === b[0] ? a[1] - b[1] : a[0] - b[0];
        });
        const cross = function (o, a, b) {
            return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
        };
        const lower = [];
        for (let i = 0; i < sorted.length; i++) {
            while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], sorted[i]) <= 0) {
                lower.pop();
            }
            lower.push(sorted[i]);
        }
        const upper = [];
        for (let i = sorted.length - 1; i >= 0; i--) {
            while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], sorted[i]) <= 0) {
                upper.pop();
            }
            upper.push(sorted[i]);
        }
        upper.pop();
        lower.pop();
        return lower.concat(upper);
    }
    function pointInPolygon(points, x, y) {
        let inside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const xi = points[i][0], yi = points[i][1];
            const xj = points[j][0], yj = points[j][1];
            // 边界单独判断，避免射线法在边上的抖动
            if ((x - xi) * (yj - yi) === (y - yi) * (xj - xi) &&
                x >= Math.min(xi, xj) && x <= Math.max(xi, xj) &&
                y >= Math.min(yi, yj) && y <= Math.max(yi, yj)) {
                return true;
            }
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
        }
        return inside;
    }
    const TRIANGLE_EPSILON = 1e-4;
    /**
     * 屏幕空间三角形命中：返回点击位置上的 NDC 深度和世界坐标，
     * 未命中返回 null。点击与悬浮共用这套精确求交。
     */
    function screenTriangleHit(camera, a, b, c, x, y) {
        const pa = camera.project(a[0], a[1], a[2]);
        const pb = camera.project(b[0], b[1], b[2]);
        const pc = camera.project(c[0], c[1], c[2]);
        if (pa[2] < -1 || pa[2] > 1 ||
            pb[2] < -1 || pb[2] > 1 ||
            pc[2] < -1 || pc[2] > 1)
            return null;
        const denominator = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
        if (Math.abs(denominator) < 1e-9)
            return null;
        const u = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / denominator;
        const v = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / denominator;
        const w = 1 - u - v;
        if (u < -TRIANGLE_EPSILON || v < -TRIANGLE_EPSILON || w < -TRIANGLE_EPSILON)
            return null;
        const depth = u * pa[2] + v * pb[2] + w * pc[2];
        if (depth < -1 || depth > 1)
            return null;
        return {
            depth: depth,
            point: [
                u * a[0] + v * b[0] + w * c[0],
                u * a[1] + v * b[1] + w * c[1],
                u * a[2] + v * b[2] + w * c[2]
            ]
        };
    }
    function meshHitAt(primitive, camera, x, y) {
        let best = null;
        const vertices = primitive.vertices;
        for (let i = 0; i + 2 < vertices.length; i += 3) {
            const hit = screenTriangleHit(camera, vertices[i], vertices[i + 1], vertices[i + 2], x, y);
            if (hit !== null && (best === null || hit.depth < best.depth))
                best = hit;
        }
        return best;
    }
    function boxHitAt(primitive, camera, x, y) {
        const halfWidth = primitive.width / 2;
        const halfDepth = primitive.depth / 2;
        const x0 = primitive.x - halfWidth;
        const x1 = primitive.x + halfWidth;
        const y0 = primitive.y;
        const y1 = primitive.y + primitive.height;
        const z0 = primitive.z - halfDepth;
        const z1 = primitive.z + halfDepth;
        const corners = [
            [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
            [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
        ];
        const indices = [
            0, 1, 2, 0, 2, 3,
            4, 6, 5, 4, 7, 6,
            0, 4, 5, 0, 5, 1,
            1, 5, 6, 1, 6, 2,
            2, 6, 7, 2, 7, 3,
            3, 7, 4, 3, 4, 0
        ];
        let best = null;
        for (let i = 0; i < indices.length; i += 3) {
            const hit = screenTriangleHit(camera, corners[indices[i]], corners[indices[i + 1]], corners[indices[i + 2]], x, y);
            if (hit !== null && (best === null || hit.depth < best.depth))
                best = hit;
        }
        return best;
    }
    function lineHitAt(screenPoints, worldPoints, depths, x, y) {
        const tolerance = 5;
        const tolerance2 = tolerance * tolerance;
        let best = null;
        for (let i = 0; i + 1 < screenPoints.length; i++) {
            const a = screenPoints[i];
            const b = screenPoints[i + 1];
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const length2 = dx * dx + dy * dy;
            if (length2 === 0)
                continue;
            const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length2));
            const px = a[0] + dx * t;
            const py = a[1] + dy * t;
            const distance2 = (x - px) * (x - px) + (y - py) * (y - py);
            if (distance2 > tolerance2)
                continue;
            const wa = worldPoints[i];
            const wb = worldPoints[i + 1];
            const point = [
                wa[0] + (wb[0] - wa[0]) * t,
                wa[1] + (wb[1] - wa[1]) * t,
                wa[2] + (wb[2] - wa[2]) * t
            ];
            const depth = depths[i] + (depths[i + 1] - depths[i]) * t;
            if (best === null || depth < best.depth) {
                best = { depth: depth, point: point, segmentIndex: i };
            }
        }
        return best;
    }
    /** 缓存 CPU 投影，覆盖柱体、散点、三角网格和折线。 */
    function projectScene(scene, camera) {
        const projected = [];
        for (let i = 0; i < scene.primitives.length; i++) {
            const primitive = scene.primitives[i];
            let points = [];
            let depth = 0;
            let center;
            let radius;
            if (primitive.kind === "box" && primitive.height > 0) {
                const corners = [
                    [primitive.x - primitive.width * 0.5, primitive.y, primitive.z - primitive.depth * 0.5],
                    [primitive.x + primitive.width * 0.5, primitive.y, primitive.z - primitive.depth * 0.5],
                    [primitive.x - primitive.width * 0.5, primitive.y, primitive.z + primitive.depth * 0.5],
                    [primitive.x + primitive.width * 0.5, primitive.y, primitive.z + primitive.depth * 0.5],
                    [primitive.x - primitive.width * 0.5, primitive.y + primitive.height, primitive.z - primitive.depth * 0.5],
                    [primitive.x + primitive.width * 0.5, primitive.y + primitive.height, primitive.z - primitive.depth * 0.5],
                    [primitive.x - primitive.width * 0.5, primitive.y + primitive.height, primitive.z + primitive.depth * 0.5],
                    [primitive.x + primitive.width * 0.5, primitive.y + primitive.height, primitive.z + primitive.depth * 0.5]
                ];
                for (let k = 0; k < corners.length; k++) {
                    const point = camera.project(corners[k][0], corners[k][1], corners[k][2]);
                    points.push([point[0], point[1]]);
                    depth += point[2];
                }
                points = convexHull(points);
                depth /= corners.length;
            }
            else if (primitive.kind === "mesh" && primitive.vertices.length) {
                // 模型编辑器导入的 mesh 没有 CPU 三角求交，先用世界包围盒投影做近似拾取。
                const bounds = primitive.bounds || (function () {
                    const min = [Infinity, Infinity, Infinity];
                    const max = [-Infinity, -Infinity, -Infinity];
                    for (let k = 0; k < primitive.vertices.length; k++) {
                        const point = primitive.vertices[k];
                        for (let c = 0; c < 3; c++) {
                            if (point[c] < min[c])
                                min[c] = point[c];
                            if (point[c] > max[c])
                                max[c] = point[c];
                        }
                    }
                    return { min, max };
                })();
                const corners = [
                    [bounds.min[0], bounds.min[1], bounds.min[2]],
                    [bounds.max[0], bounds.min[1], bounds.min[2]],
                    [bounds.min[0], bounds.min[1], bounds.max[2]],
                    [bounds.max[0], bounds.min[1], bounds.max[2]],
                    [bounds.min[0], bounds.max[1], bounds.min[2]],
                    [bounds.max[0], bounds.max[1], bounds.min[2]],
                    [bounds.min[0], bounds.max[1], bounds.max[2]],
                    [bounds.max[0], bounds.max[1], bounds.max[2]]
                ];
                for (let k = 0; k < corners.length; k++) {
                    const point = camera.project(corners[k][0], corners[k][1], corners[k][2]);
                    points.push([point[0], point[1]]);
                    depth += point[2];
                }
                points = convexHull(points);
                depth /= corners.length;
            }
            else if (primitive.kind === "point" && primitive.size > 0) {
                const point = camera.project(primitive.x, primitive.y, primitive.z);
                radius = Math.max(1, primitive.size * 0.5) + 2;
                center = [point[0], point[1]];
                points = [
                    [point[0] - radius, point[1] - radius],
                    [point[0] + radius, point[1] + radius]
                ];
                depth = point[2];
            }
            else if (primitive.kind === "line" && primitive.points.length >= 2) {
                const screenDepths = [];
                for (let k = 0; k < primitive.points.length; k++) {
                    const point = camera.project(primitive.points[k][0], primitive.points[k][1], primitive.points[k][2]);
                    points.push([point[0], point[1]]);
                    screenDepths.push(point[2]);
                    depth += point[2];
                }
                depth /= primitive.points.length;
                projected.push({
                    primitive: primitive,
                    points: points,
                    depth: depth,
                    worldPoints: primitive.points,
                    screenDepths: screenDepths
                });
                continue;
            }
            else {
                continue;
            }
            projected.push({
                primitive: primitive,
                points: points,
                depth: depth,
                center: center,
                radius: radius
            });
        }
        return projected;
    }
    /** 屏幕坐标 -> 最近图元。mesh / box 按三角面精确求交，折线按屏幕距离命中。 */
    function hitTest(projected, x, y, camera) {
        let best = null;
        let bestDepth = Infinity;
        let bestPoint;
        let bestSegmentIndex;
        for (let i = 0; i < projected.length; i++) {
            const item = projected[i];
            const primitive = item.primitive;
            let depth = item.depth;
            let hitPoint;
            let segmentIndex;
            if (primitive.kind === "line" && primitive.userData && primitive.userData.__axes)
                continue;
            if (primitive.kind === "point") {
                const dx = x - item.center[0];
                const dy = y - item.center[1];
                if (dx * dx + dy * dy > item.radius * item.radius)
                    continue;
                hitPoint = [primitive.x, primitive.y, primitive.z];
            }
            else {
                const points = item.points;
                let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
                for (let k = 0; k < points.length; k++) {
                    if (points[k][0] < minX)
                        minX = points[k][0];
                    if (points[k][0] > maxX)
                        maxX = points[k][0];
                    if (points[k][1] < minY)
                        minY = points[k][1];
                    if (points[k][1] > maxY)
                        maxY = points[k][1];
                }
                if (primitive.kind === "line") {
                    minX -= 5;
                    minY -= 5;
                    maxX += 5;
                    maxY += 5;
                }
                if (x < minX || x > maxX || y < minY || y > maxY)
                    continue;
                if (primitive.kind === "line") {
                    if (!item.worldPoints || !item.screenDepths)
                        continue;
                    const hit = lineHitAt(item.points, item.worldPoints, item.screenDepths, x, y);
                    if (hit === null)
                        continue;
                    depth = hit.depth;
                    hitPoint = hit.point;
                    segmentIndex = hit.segmentIndex;
                }
                else if (camera && primitive.kind === "mesh") {
                    const hit = meshHitAt(primitive, camera, x, y);
                    if (hit === null)
                        continue;
                    depth = hit.depth;
                    hitPoint = hit.point;
                }
                else if (camera && primitive.kind === "box") {
                    const hit = boxHitAt(primitive, camera, x, y);
                    if (hit === null)
                        continue;
                    depth = hit.depth;
                    hitPoint = hit.point;
                }
                else if (!pointInPolygon(points, x, y)) {
                    continue;
                }
            }
            if (depth < bestDepth) {
                bestDepth = depth;
                best = primitive;
                bestPoint = hitPoint;
                bestSegmentIndex = segmentIndex;
            }
        }
        if (!best)
            return null;
        return {
            seriesIndex: best.seriesIndex,
            dataIndex: best.dataIndex,
            seriesType: best.kind === "box" ? "bar3D" : best.kind === "mesh" ? "mesh3D" : best.kind === "line" ? "line3D" : "scatter3D",
            kind: best.kind,
            userData: best.userData,
            point: bestPoint,
            segmentIndex: bestSegmentIndex,
            primitive: best
        };
    }

    function composeMatrix(translation, rotation, scale) {
        const t = translation || [0, 0, 0];
        const q = rotation || [0, 0, 0, 1];
        const s = scale || [1, 1, 1];
        const x = q[0], y = q[1], z = q[2], w = q[3];
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, xy = x * y2, xz = x * z2;
        const yy = y * y2, yz = y * z2, zz = z * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        return [
            (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
            (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
            (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
            t[0], t[1], t[2], 1
        ];
    }
    function multiplyMatrix(a, b) {
        const out = new Array(16);
        for (let col = 0; col < 4; col += 1) {
            for (let row = 0; row < 4; row += 1) {
                out[col * 4 + row] =
                    a[row] * b[col * 4] +
                        a[4 + row] * b[col * 4 + 1] +
                        a[8 + row] * b[col * 4 + 2] +
                        a[12 + row] * b[col * 4 + 3];
            }
        }
        return out;
    }
    function nodeMatrix(node) {
        if (node.matrix && node.matrix.length === 16)
            return node.matrix.slice();
        return composeMatrix(node.translation, node.rotation, node.scale);
    }
    function transformPoint(matrix, point) {
        const x = point[0], y = point[1], z = point[2];
        const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15] || 1;
        return [
            (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w,
            (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w,
            (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) / w
        ];
    }
    function transformNormal(matrix, normal) {
        const a00 = matrix[0], a10 = matrix[1], a20 = matrix[2];
        const a01 = matrix[4], a11 = matrix[5], a21 = matrix[6];
        const a02 = matrix[8], a12 = matrix[9], a22 = matrix[10];
        const x = normal[0], y = normal[1], z = normal[2];
        const nx = (a11 * a22 - a12 * a21) * x + (a12 * a20 - a10 * a22) * y + (a10 * a21 - a11 * a20) * z;
        const ny = (a02 * a21 - a01 * a22) * x + (a00 * a22 - a02 * a20) * y + (a01 * a20 - a00 * a21) * z;
        const nz = (a01 * a12 - a02 * a11) * x + (a02 * a10 - a00 * a12) * y + (a00 * a11 - a01 * a10) * z;
        const length = Math.hypot(nx, ny, nz) || 1;
        return [nx / length, ny / length, nz / length];
    }
    function determinant(matrix) {
        const a00 = matrix[0], a10 = matrix[1], a20 = matrix[2];
        const a01 = matrix[4], a11 = matrix[5], a21 = matrix[6];
        const a02 = matrix[8], a12 = matrix[9], a22 = matrix[10];
        return a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
    }
    function baseColorFactorOf(material) {
        return (material && material.baseColorFactor) || [1, 1, 1, 1];
    }
    function colorOf(material) {
        const factor = baseColorFactorOf(material);
        const r = Math.round((factor[0] === undefined ? 1 : factor[0]) * 255);
        const g = Math.round((factor[1] === undefined ? 1 : factor[1]) * 255);
        const b = Math.round((factor[2] === undefined ? 1 : factor[2]) * 255);
        return `rgb(${r},${g},${b})`;
    }
    function opacityOf(material) {
        if (!material || material.alphaMode !== "BLEND")
            return 1;
        const factor = material.baseColorFactor || [1, 1, 1, 1];
        const alpha = factor[3] === undefined ? 1 : factor[3];
        return Math.max(0, Math.min(1, alpha));
    }
    function vertexColorOf(data, vertexIndex, stride, factor = [1, 1, 1, 1]) {
        if (!data || stride <= 0)
            return null;
        const offset = vertexIndex * stride;
        if (offset + 2 >= data.length)
            return null;
        const normalize = (value) => Math.max(0, Math.min(1, value > 1 ? value / 255 : value));
        const fr = factor[0] === undefined ? 1 : factor[0];
        const fg = factor[1] === undefined ? 1 : factor[1];
        const fb = factor[2] === undefined ? 1 : factor[2];
        const r = Math.round(normalize(data[offset]) * fr * 255);
        const g = Math.round(normalize(data[offset + 1]) * fg * 255);
        const b = Math.round(normalize(data[offset + 2]) * fb * 255);
        const alpha = stride >= 4 && offset + 3 < data.length ? normalize(data[offset + 3]) : 1;
        return alpha < 1 ? `rgba(${r},${g},${b},${alpha})` : `rgb(${r},${g},${b})`;
    }
    function vertexColorStride(data, vertexCount) {
        if (!data || !data.length)
            return 0;
        if (data.length === vertexCount * 4)
            return 4;
        if (data.length === vertexCount * 3)
            return 3;
        return 4;
    }
    function worldMatrices(model) {
        const byId = new Map();
        const children = new Map();
        const roots = [];
        model.nodes.forEach((node) => {
            const id = node.id || `${node.name || "node"}-${byId.size}`;
            if (!node.id)
                node.id = id;
            byId.set(id, node);
            if (!node.parent)
                roots.push(node);
        });
        model.nodes.forEach((node) => {
            if (!node.parent)
                return;
            const list = children.get(node.parent) || [];
            list.push(node.id || "");
            children.set(node.parent, list);
        });
        const matrices = new Map();
        const walk = (node, parent) => {
            const world = parent ? multiplyMatrix(parent, nodeMatrix(node)) : nodeMatrix(node);
            matrices.set(node.id || "", world);
            (children.get(node.id || "") || []).forEach((childId) => {
                const child = byId.get(childId);
                if (child)
                    walk(child, world);
            });
        };
        roots.forEach((node) => walk(node));
        // 处理 parent 指向不存在节点的情况，避免整棵子树丢失。
        model.nodes.forEach((node) => {
            if (!matrices.has(node.id || ""))
                walk(node);
        });
        return matrices;
    }
    function identityMatrix() {
        return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    }
    /**
     * 按节点 / mesh 权重把 morph target 的增量叠加到基础属性。
     * 只有权重非零时才复制数组；静态模型不启用 morph 时没有额外分配。
     */
    function morphAttributes(primitive, meshWeights, node) {
        const attributes = primitive.attributes;
        const targets = primitive.targets || [];
        if (!targets.length)
            return { position: attributes.POSITION, normal: attributes.NORMAL };
        const weights = node.weights && node.weights.length ? node.weights : (meshWeights || []);
        let position;
        let normal;
        for (let targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
            const weight = Number(weights[targetIndex]) || 0;
            if (Math.abs(weight) < 1e-8)
                continue;
            const target = targets[targetIndex];
            if (target.POSITION && target.POSITION.length) {
                if (!position)
                    position = Array.from(attributes.POSITION);
                const source = target.POSITION;
                for (let i = 0; i < position.length; i += 1)
                    position[i] += (source[i] || 0) * weight;
            }
            if (target.NORMAL && target.NORMAL.length && attributes.NORMAL) {
                if (!normal)
                    normal = Array.from(attributes.NORMAL);
                const source = target.NORMAL;
                for (let i = 0; i < normal.length; i += 1)
                    normal[i] += (source[i] || 0) * weight;
            }
        }
        return {
            position: position || attributes.POSITION,
            normal: normal || attributes.NORMAL
        };
    }
    /**
     * 准备一个 primitive 的关节矩阵。jointWorld * inverseBind 把
     * 网格局部坐标直接映射到世界坐标，因此蒙皮网格不再叠加 mesh 节点矩阵。
     * glTF 允许 JOINTS_0 / WEIGHTS_0 与 JOINTS_1 / WEIGHTS_1 两组，共 8 个权重。
     */
    function skinSetup(model, node, attributes, matrices) {
        if (node.skin === undefined || !model.skins || !model.skins[node.skin])
            return null;
        const skin = model.skins[node.skin];
        if (!skin.joints || !skin.joints.length)
            return null;
        const sets = [];
        for (let index = 0; index < 2; index += 1) {
            const joints = attributes[index === 0 ? "JOINTS_0" : "JOINTS_1"];
            const weights = attributes[index === 0 ? "WEIGHTS_0" : "WEIGHTS_1"];
            if (!joints || !weights)
                continue;
            if (!joints.length || joints.length % 4 !== 0 || joints.length !== weights.length)
                continue;
            sets.push({ joints, weights });
        }
        if (!sets.length)
            return null;
        const jointMatrices = skin.joints.map((jointId, index) => {
            const jointWorld = matrices.get(jointId) || identityMatrix();
            const inverseBind = skin.inverseBindMatrices && skin.inverseBindMatrices[index];
            return inverseBind && inverseBind.length === 16
                ? multiplyMatrix(jointWorld, inverseBind)
                : jointWorld;
        });
        return { sets, jointMatrices };
    }
    /** 一个顶点的所有关节权重混合矩阵；权重和为 0 时返回 null，退回节点矩阵。 */
    function skinMatrixAt(skin, vertexIndex) {
        const offset = vertexIndex * 4;
        const blended = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let total = 0;
        for (const set of skin.sets) {
            if (offset + 3 >= set.joints.length)
                continue;
            for (let i = 0; i < 4; i += 1) {
                const weight = Number(set.weights[offset + i]) || 0;
                if (weight <= 0)
                    continue;
                const jointIndex = Math.round(Number(set.joints[offset + i]));
                const matrix = skin.jointMatrices[jointIndex];
                if (!matrix)
                    continue;
                total += weight;
                for (let k = 0; k < 16; k += 1)
                    blended[k] += matrix[k] * weight;
            }
        }
        if (total <= 0)
            return null;
        for (let k = 0; k < 16; k += 1)
            blended[k] /= total;
        return blended;
    }
    /**
     * 把 ModelAsset 的节点和网格翻译成场景图元。
     *
     * 这是核心包唯一消费模型数据的地方；加载器只负责解析，不关心渲染。
     */
    function addModelToScene(scene, model, options = {}) {
        const matrices = worldMatrices(model);
        const useTextures = options.textures !== false;
        model.nodes.forEach((node, nodeIndex) => {
            if (node.mesh === undefined || node.mesh === null)
                return;
            const mesh = model.meshes[node.mesh];
            if (!mesh)
                return;
            const world = matrices.get(node.id || "");
            if (!world)
                return;
            const determinantValue = determinant(world);
            const userData = Object.assign(Object.assign({}, (node.extras && typeof node.extras === "object" ? node.extras : {})), { nodeId: node.id, nodeName: node.name, mesh: node.mesh, node: nodeIndex });
            mesh.primitives.forEach((primitive, primitiveIndex) => {
                const attributes = primitive.attributes || {};
                const morphed = morphAttributes(primitive, mesh.weights, node);
                const position = morphed.position;
                const normalData = morphed.normal;
                if (!position || !position.length)
                    return;
                const skin = skinSetup(model, node, attributes, matrices);
                const colorData = attributes.COLOR_0;
                const vertexCount = position.length / 3;
                const colorStride = vertexColorStride(colorData, vertexCount);
                const materialIndex = primitive.material;
                const material = materialIndex !== undefined && model.materials
                    ? model.materials[materialIndex]
                    : undefined;
                const textureIndex = material && material.baseColorTexture !== undefined
                    ? material.baseColorTexture
                    : undefined;
                const texture = useTextures && textureIndex !== undefined && model.textures
                    ? model.textures[textureIndex]
                    : null;
                const textureSource = texture && texture.source ? texture.source : null;
                const uvData = textureSource && attributes.TEXCOORD_0 ? attributes.TEXCOORD_0 : null;
                const color = colorOf(material);
                const colorFactor = baseColorFactorOf(material);
                const opacity = opacityOf(material);
                const indices = primitive.indices && primitive.indices.length
                    ? Array.from(primitive.indices)
                    : Array.from({ length: position.length / 3 }, (_, i) => i);
                const mode = primitive.mode || "triangles";
                const extra = Object.assign(Object.assign(Object.assign({}, userData), { primitive: primitiveIndex, mode }), (node.skin !== undefined ? { skin: node.skin } : {}));
                if (mode === "points") {
                    indices.forEach((vertexIndex) => {
                        const p = vertexIndex * 3;
                        if (p + 2 >= position.length)
                            return;
                        const matrix = (skin && skinMatrixAt(skin, vertexIndex)) || world;
                        const point = transformPoint(matrix, [position[p], position[p + 1], position[p + 2]]);
                        scene.addPoint({
                            x: point[0], y: point[1], z: point[2],
                            color: vertexColorOf(colorData, vertexIndex, colorStride, colorFactor) || color,
                            opacity,
                            size: 4,
                            seriesIndex: nodeIndex,
                            dataIndex: primitiveIndex,
                            userData: extra
                        });
                    });
                    return;
                }
                if (mode === "lines") {
                    for (let i = 0; i + 1 < indices.length; i += 2) {
                        const a = indices[i] * 3;
                        const b = indices[i + 1] * 3;
                        if (a + 2 >= position.length || b + 2 >= position.length)
                            continue;
                        const matrixA = (skin && skinMatrixAt(skin, indices[i])) || world;
                        const matrixB = (skin && skinMatrixAt(skin, indices[i + 1])) || world;
                        const p0 = transformPoint(matrixA, [position[a], position[a + 1], position[a + 2]]);
                        const p1 = transformPoint(matrixB, [position[b], position[b + 1], position[b + 2]]);
                        const colorA = vertexColorOf(colorData, indices[i], colorStride, colorFactor);
                        const colorB = vertexColorOf(colorData, indices[i + 1], colorStride, colorFactor);
                        scene.addLine({
                            points: [p0, p1],
                            color,
                            colors: colorA && colorB ? [colorA, colorB] : undefined,
                            opacity,
                            seriesIndex: nodeIndex,
                            dataIndex: primitiveIndex,
                            userData: extra
                        });
                    }
                    return;
                }
                if (determinantValue < 0) {
                    for (let i = 0; i + 2 < indices.length; i += 3) {
                        const swap = indices[i + 1];
                        indices[i + 1] = indices[i + 2];
                        indices[i + 2] = swap;
                    }
                }
                const vertices = [];
                const normals = [];
                const uvs = [];
                const colors = [];
                for (let i = 0; i < indices.length; i += 1) {
                    const vertexIndex = indices[i];
                    const p = vertexIndex * 3;
                    if (p + 2 >= position.length)
                        continue;
                    const matrix = (skin && skinMatrixAt(skin, vertexIndex)) || world;
                    vertices.push(transformPoint(matrix, [position[p], position[p + 1], position[p + 2]]));
                    if (colorData) {
                        colors.push(vertexColorOf(colorData, vertexIndex, colorStride, colorFactor) || color);
                    }
                    if (normalData && normalData.length >= p + 3) {
                        normals.push(transformNormal(matrix, [
                            normalData[p], normalData[p + 1], normalData[p + 2]
                        ]));
                    }
                    if (uvData && uvData.length >= vertexIndex * 2 + 2) {
                        uvs.push([uvData[vertexIndex * 2], uvData[vertexIndex * 2 + 1]]);
                    }
                }
                if (!vertices.length || vertices.length % 3 !== 0)
                    return;
                scene.addMesh({
                    vertices,
                    normals: normals.length === vertices.length ? normals : undefined,
                    uvs: uvData && uvs.length === vertices.length ? uvs : undefined,
                    texture: uvData && uvs.length === vertices.length ? textureSource || undefined : undefined,
                    colors: colors.length === vertices.length ? colors : undefined,
                    color,
                    opacity,
                    seriesIndex: nodeIndex,
                    dataIndex: primitiveIndex,
                    userData: extra
                });
            });
        });
    }

    /*!
     * glTF 节点动画控制器：在 CPU 侧重算节点 TRS，再复用 model.ts 的图元构建。
     *
     * 处理节点 translation / rotation / scale / weights（含 CUBICSPLINE 切线）；带 JOINTS_0 / WEIGHTS_0 与 JOINTS_1 / WEIGHTS_1 的蒙皮网格会在每帧按关节姿态烘焙，morph target 按节点权重逐帧混合。
     * 每帧重建模型图元，适合文档级场景；超大模型建议后续切换到 GPU 骨骼。
     */
    const EPS = 1e-6;
    const ANIMATION_OWNER = Symbol("renderer3d.animationOwner");
    function cloneNodes(nodes) {
        return nodes.map((node) => (Object.assign(Object.assign({}, node), { translation: node.translation ? node.translation.slice() : undefined, rotation: node.rotation ? node.rotation.slice() : undefined, scale: node.scale ? node.scale.slice() : undefined, matrix: node.matrix ? node.matrix.slice() : undefined, weights: node.weights ? node.weights.slice() : undefined })));
    }
    function resetNode(node, base) {
        if (!base)
            return;
        node.translation = base.translation ? base.translation.slice() : undefined;
        node.rotation = base.rotation ? base.rotation.slice() : undefined;
        node.scale = base.scale ? base.scale.slice() : undefined;
        node.matrix = base.matrix ? base.matrix.slice() : undefined;
        node.weights = base.weights ? base.weights.slice() : undefined;
    }
    function lerp(a, b, t) {
        return a + (b - a) * t;
    }
    function slerp(a, b, t) {
        let ax = a[0], ay = a[1], az = a[2], aw = a[3];
        let bx = b[0], by = b[1], bz = b[2], bw = b[3];
        let dot = ax * bx + ay * by + az * bz + aw * bw;
        if (dot < 0) {
            dot = -dot;
            bx = -bx;
            by = -by;
            bz = -bz;
            bw = -bw;
        }
        if (dot > 0.9995) {
            const x = lerp(ax, bx, t), y = lerp(ay, by, t), z = lerp(az, bz, t), w = lerp(aw, bw, t);
            const length = Math.hypot(x, y, z, w) || 1;
            return [x / length, y / length, z / length, w / length];
        }
        const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
        const sin = Math.sin(angle);
        const wa = Math.sin((1 - t) * angle) / sin;
        const wb = Math.sin(t * angle) / sin;
        return [ax * wa + bx * wb, ay * wa + by * wb, az * wa + bz * wb, aw * wa + bw * wb];
    }
    function channelComponents(channel) {
        if (channel.path === "rotation")
            return 4;
        if (channel.path === "weights") {
            const keyCount = channel.input.length || 0;
            if (!keyCount)
                return 0;
            const valuesPerKey = channel.output.length / keyCount;
            return channel.interpolation === "CUBICSPLINE" ? valuesPerKey / 3 : valuesPerKey;
        }
        return 3;
    }
    function valueAt(channel, index, cubic) {
        const components = channelComponents(channel);
        const stride = cubic ? components * 3 : components;
        const offset = index * stride + (cubic ? components : 0);
        return channel.output.slice(offset, offset + components);
    }
    function tangentAt(channel, index, outgoing) {
        const components = channelComponents(channel);
        const stride = components * 3;
        const offset = index * stride + (outgoing ? components * 2 : 0);
        return channel.output.slice(offset, offset + components);
    }
    function cubicValue(a, b, tangentA, tangentB, ratio, delta) {
        const t2 = ratio * ratio;
        const t3 = t2 * ratio;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + ratio;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;
        const out = [];
        for (let i = 0; i < a.length; i += 1) {
            const p0 = a[i] === undefined ? 0 : a[i];
            const p1 = b[i] === undefined ? 0 : b[i];
            const m0 = (tangentA[i] === undefined ? 0 : tangentA[i]) * delta;
            const m1 = (tangentB[i] === undefined ? 0 : tangentB[i]) * delta;
            out.push(h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1);
        }
        return out;
    }
    function sampleChannel(channel, time) {
        const components = channelComponents(channel);
        const cubic = channel.interpolation === "CUBICSPLINE";
        const stride = cubic ? components * 3 : components;
        const keyCount = Math.floor(channel.output.length / stride);
        const times = channel.input;
        if (!keyCount || !times.length)
            return null;
        if (time <= times[0] || keyCount === 1)
            return valueAt(channel, 0, cubic);
        const last = Math.min(keyCount - 1, times.length - 1);
        if (time >= times[last])
            return valueAt(channel, last, cubic);
        let index = 0;
        while (index < last && time >= times[index + 1])
            index += 1;
        const t0 = times[index];
        const t1 = times[index + 1];
        const ratio = t1 - t0 > EPS ? (time - t0) / (t1 - t0) : 0;
        const clamped = Math.max(0, Math.min(1, ratio));
        const a = valueAt(channel, index, cubic);
        const b = valueAt(channel, index + 1, cubic);
        if (!a || !b)
            return null;
        if (channel.interpolation === "STEP")
            return a;
        if (cubic) {
            const value = cubicValue(a, b, tangentAt(channel, index, true), tangentAt(channel, index + 1, false), clamped, t1 - t0);
            if (channel.path === "rotation" && value.length >= 4) {
                const length = Math.hypot(value[0], value[1], value[2], value[3]) || 1;
                return [value[0] / length, value[1] / length, value[2] / length, value[3] / length];
            }
            return value;
        }
        if (channel.path === "rotation" && a.length >= 4 && b.length >= 4) {
            return slerp(a, b, clamped);
        }
        const out = [];
        for (let i = 0; i < components; i += 1) {
            out.push(lerp(a[i] === undefined ? 0 : a[i], b[i] === undefined ? 0 : b[i], clamped));
        }
        return out;
    }
    /**
     * 一个 ModelAsset 的可播放实例。控制器自己维护节点副本与场景图元，
     * 每次 update/seek 只替换自己加入的那一段 primitives，不碰业务自己画的其它图元。
     */
    class ModelAnimationController {
        __rangeStart() {
            const current = this.__scene.primitives.findIndex((primitive) => primitive && primitive[ANIMATION_OWNER] === this);
            return current >= 0 ? current : Math.min(this.__start, this.__scene.primitives.length);
        }
        __rangeCount() {
            return this.__scene.primitives.reduce((count, primitive) => count + (primitive && primitive[ANIMATION_OWNER] === this ? 1 : 0), 0);
        }
        constructor(scene, asset, options = {}) {
            this.__baseById = new Map();
            this.__clipIndex = 0;
            this.__time = 0;
            this.__playing = false;
            this.__start = 0;
            this.__count = 0;
            this.__scene = scene;
            this.__asset = asset;
            this.__options = { textures: options.textures !== false };
            this.__baseNodes = cloneNodes(asset.nodes);
            for (const node of this.__baseNodes) {
                if (node.id)
                    this.__baseById.set(node.id, node);
            }
            this.__nodes = cloneNodes(asset.nodes);
            this.__nodeById = new Map();
            for (const node of this.__nodes) {
                if (node.id)
                    this.__nodeById.set(node.id, node);
            }
            this.__animations = (asset.animations || []).filter((clip) => clip && clip.channels && clip.channels.length);
            this.__start = scene.primitives.length;
            this.__rebuild();
        }
        get clips() {
            return this.__animations.map((clip, index) => clip.name || `动画 ${index + 1}`);
        }
        get clipName() {
            const clip = this.__animations[this.__clipIndex];
            return clip ? clip.name || `动画 ${this.__clipIndex + 1}` : "";
        }
        get duration() {
            let max = 0;
            const clip = this.__animations[this.__clipIndex];
            if (!clip)
                return 0;
            // 编辑器允许剪辑时长独立于最后一个关键帧，便于在空尾段继续插帧。
            const declared = Number(clip.duration) || 0;
            if (declared > max)
                max = declared;
            for (const channel of clip.channels) {
                const last = channel.input.length ? channel.input[channel.input.length - 1] : 0;
                if (last > max)
                    max = last;
            }
            return max;
        }
        get currentTime() {
            return this.__time;
        }
        get playing() {
            return this.__playing;
        }
        play() {
            this.__playing = true;
            return this;
        }
        pause() {
            this.__playing = false;
            return this;
        }
        seek(seconds) {
            this.__time = Math.max(0, Number(seconds) || 0);
            this.__apply();
            return this;
        }
        update(deltaSeconds) {
            if (!this.__playing)
                return this;
            const duration = this.duration;
            if (!duration)
                return this;
            this.__time += Math.max(0, Number(deltaSeconds) || 0);
            if (this.__time > duration)
                this.__time = this.__time % duration;
            this.__apply();
            return this;
        }
        selectClip(nameOrIndex) {
            let index = -1;
            if (typeof nameOrIndex === "number")
                index = nameOrIndex;
            else
                index = this.__animations.findIndex((clip, i) => (clip.name || `动画 ${i + 1}`) === nameOrIndex);
            if (index < 0 || index >= this.__animations.length)
                return this;
            this.__clipIndex = index;
            this.__time = 0;
            this.__apply();
            return this;
        }
        dispose() {
            const start = this.__rangeStart();
            const count = this.__rangeCount() || this.__count;
            this.__scene.primitives.splice(start, count);
            this.__count = 0;
            this.__playing = false;
            return this;
        }
        __apply() {
            const clip = this.__animations[this.__clipIndex];
            if (!clip)
                return;
            const duration = this.duration;
            const time = duration > 0 ? Math.min(this.__time, duration) : 0;
            for (const node of this.__nodes) {
                resetNode(node, this.__baseById.get(node.id || ""));
            }
            for (const channel of clip.channels) {
                const node = this.__nodeById.get(channel.node);
                if (!node)
                    continue;
                const value = sampleChannel(channel, time);
                if (!value)
                    continue;
                node.matrix = undefined;
                if (channel.path === "rotation") {
                    const length = Math.hypot(value[0], value[1], value[2], value[3]) || 1;
                    node.rotation = [value[0] / length, value[1] / length, value[2] / length, value[3] / length];
                }
                else if (channel.path === "translation") {
                    node.translation = value;
                }
                else if (channel.path === "scale") {
                    node.scale = value;
                }
                else if (channel.path === "weights") {
                    node.weights = value;
                }
            }
            this.__rebuild();
        }
        __rebuild() {
            const temp = new Scene3D();
            addModelToScene(temp, Object.assign(Object.assign({}, this.__asset), { nodes: this.__nodes }), this.__options);
            const next = temp.primitives;
            for (const primitive of next)
                primitive[ANIMATION_OWNER] = this;
            const start = this.__rangeStart();
            this.__scene.primitives.splice(start, this.__rangeCount() || this.__count, ...next);
            this.__start = start;
            this.__count = next.length;
        }
    }

    /**
     * WebGL 批次渲染器：
     * - 场景只收集图元，顶点拼装由 core/vertex-batch 负责；
     * - 拾取由 core/hit 负责，只缓存柱体与散点；
     * - 坐标轴文字用 DOM overlay，避免在 WebGL 里生成文字纹理。
     */
    class Renderer3D {
        constructor(el, options = {}) {
            this.width = 1;
            this.height = 1;
            this.dpr = 1;
            this.canvas = null;
            this.gl = null;
            this.scene = new Scene3D();
            this.light = { ambient: 0.55, intensity: 0.65, direction: [0.4, 0.75, 0.5], color: [1, 1, 1] };
            this.__batch = null;
            this.__texturedBatch = null;
            this.__projected = [];
            this.__axes = null;
            if (!el) {
                throw new Error("VISLite Renderer3D:The mount point requires an HTMLElement type but encountered null.");
            }
            this.el = el;
            this.dpr = options.dpr !== undefined
                ? options.dpr
                : (options.pixelRatio !== undefined ? options.pixelRatio : 1);
            if (this.dpr <= 0)
                this.dpr = 1;
            this.width = options.width !== undefined ? options.width : el.clientWidth;
            this.height = options.height !== undefined ? options.height : el.clientHeight;
            this.camera = new Camera3D(options.camera);
            this.camera.setSize(this.width, this.height);
            if (options.light)
                this.setLight(options.light);
            try {
                this.initWebGL(options);
            }
            catch (error) {
                // getWebGLContext 可能已经插入画布但还没返回给实例，失败时一并清掉。
                const stray = this.el._vislite_webgl_canvas_;
                if (stray && stray.parentNode === this.el) {
                    this.el.removeChild(stray);
                }
                delete this.el._vislite_webgl_canvas_;
                this.dispose();
                throw new Error("VISLite Renderer3D: WebGL is not available. " +
                    "This renderer no longer falls back to Canvas; check the device/browser WebGL support.");
            }
        }
        initWebGL(options) {
            const gl = vislite.getWebGLContext(this.el, 1, "scaleToFill", {
                pixelRatio: this.dpr,
                prepend: options.prepend !== undefined ? options.prepend : true,
                zIndex: options.zIndex !== undefined ? options.zIndex : 0,
                context: options.context || {
                    alpha: true,
                    antialias: true,
                    premultipliedAlpha: false
                }
            });
            this.gl = gl;
            this.canvas = gl.canvas;
            this.canvas.style.position = "absolute";
            this.canvas.style.left = "0";
            this.canvas.style.top = "0";
            this.__batch = new WebGLBatch(gl);
            this.resize(this.width, this.height);
        }
        resize(width, height) {
            const nextWidth = width !== undefined ? width : this.el.clientWidth;
            const nextHeight = height !== undefined ? height : this.el.clientHeight;
            this.width = nextWidth;
            this.height = nextHeight;
            this.camera.setSize(nextWidth, nextHeight);
            this.__projected = [];
            if (this.canvas && this.gl) {
                const pixelWidth = Math.max(1, Math.round(nextWidth * this.dpr));
                const pixelHeight = Math.max(1, Math.round(nextHeight * this.dpr));
                this.canvas.style.width = nextWidth + "px";
                this.canvas.style.height = nextHeight + "px";
                this.canvas.width = pixelWidth;
                this.canvas.height = pixelHeight;
                this.gl.viewport(0, 0, pixelWidth, pixelHeight);
            }
            if (this.__axes)
                this.__axes.resize(nextWidth, nextHeight);
            return this;
        }
        begin() {
            this.scene.clear();
            this.__projected = [];
            if (this.__axes)
                this.__axes.clear();
            return this;
        }
        addBox(options) {
            this.scene.addBox(options);
            return this;
        }
        addPoint(options) {
            this.scene.addPoint(options);
            return this;
        }
        addLine(options) {
            this.scene.addLine(options);
            return this;
        }
        addMesh(options) {
            this.scene.addMesh(options);
            return this;
        }
        addSurface(options) {
            this.scene.addSurface(options);
            return this;
        }
        /** 最近一次 add 方法产生的图元，便于保存句柄后更新或删除。 */
        get lastPrimitive() {
            const primitives = this.scene.primitives;
            return primitives.length > 0 ? primitives[primitives.length - 1] : null;
        }
        getPrimitive(index) {
            return this.scene.primitives[index] || null;
        }
        /**
         * 原地修改一个图元字段并清空拾取缓存；下一次 render() 会按新字段重建批次。
         * 不要修改 kind；需要换类型时请 remove 后重新 add。
         */
        update(primitive, patch) {
            if (this.scene.primitives.indexOf(primitive) < 0) {
                throw new Error("Renderer3D.update: primitive is not in the current scene.");
            }
            if (primitive.kind === "mesh") {
                const nextTexture = patch.texture !== undefined
                    ? patch.texture
                    : primitive.texture;
                const nextUvs = patch.uvs !== undefined
                    ? patch.uvs
                    : primitive.uvs;
                if (nextTexture && !nextUvs) {
                    throw new Error("Renderer3D.update: mesh uvs are required when texture is provided.");
                }
            }
            Object.assign(primitive, patch);
            if (patch.opacity !== undefined) {
                const opacity = Number(patch.opacity);
                primitive.opacity = opacity < 0 ? 0 : (opacity > 1 ? 1 : opacity);
            }
            this.__projected = [];
            return this;
        }
        /** 按图元引用或数组下标删除；下次 render() 生效。 */
        remove(primitiveOrIndex) {
            const primitives = this.scene.primitives;
            const index = typeof primitiveOrIndex === "number"
                ? primitiveOrIndex
                : primitives.indexOf(primitiveOrIndex);
            if (index >= 0 && index < primitives.length) {
                primitives.splice(index, 1);
                this.__projected = [];
            }
            return this;
        }
        /**
         * 把 ModelAsset 的网格挂到当前场景；通常紧接着 gltf.load() 使用。
         * 不会清空已有图元，节点矩阵在加入时烘焙成世界坐标。
         */
        addModel(asset, options = {}) {
            addModelToScene(this.scene, asset, options);
            return this;
        }
        /**
         * 播放 ModelAsset 里的节点 TRS 动画。控制器需要业务在渲染循环里调用
         * `controller.update(deltaSeconds)`；它只替换自己加入的图元，不清空场景。
         */
        addAnimatedModel(asset, options = {}) {
            return new ModelAnimationController(this.scene, asset, options);
        }
        /**
         * 坐标轴只添加折线；刻度文字稍后由 render() 投影到 DOM overlay。
         * 每帧调用一次即可，和 begin() 的节奏保持一致。
         */
        addAxes(options = {}) {
            const axes = buildAxes(options);
            for (let i = 0; i < axes.lines.length; i++) {
                this.scene.addLine(axes.lines[i]);
            }
            if (!this.__axes) {
                this.__axes = new AxesOverlay(this.el, this.width, this.height);
            }
            this.__axes.setLabels(axes.labels, {
                color: options.labelColor || "#aeb9c8",
                fontSize: options.fontSize || 11
            });
            return this;
        }
        setLight(light) {
            if (!light)
                return this;
            if (typeof light.ambient === "number") {
                this.light.ambient = light.ambient;
            }
            else if (light.ambient && light.ambient.intensity !== undefined) {
                this.light.ambient = light.ambient.intensity;
            }
            if (light.intensity !== undefined) {
                this.light.intensity = light.intensity;
            }
            else if (light.main && light.main.intensity !== undefined) {
                this.light.intensity = light.main.intensity;
            }
            if (Array.isArray(light.direction) && light.direction.length >= 3) {
                const direction = [
                    Number(light.direction[0]) || 0,
                    Number(light.direction[1]) || 0,
                    Number(light.direction[2]) || 0
                ];
                // 零向量会让着色器里的 normalize 得到 NaN，保留上一方向更安全。
                if (Math.hypot(direction[0], direction[1], direction[2]) > 1e-6) {
                    this.light.direction = direction;
                }
            }
            if (Array.isArray(light.color) && light.color.length >= 3) {
                this.light.color = [
                    Number(light.color[0]) || 0,
                    Number(light.color[1]) || 0,
                    Number(light.color[2]) || 0
                ];
            }
            return this;
        }
        render() {
            this.renderWebGL();
            return this;
        }
        __hasTextured() {
            for (let i = 0; i < this.scene.primitives.length; i++) {
                const primitive = this.scene.primitives[i];
                if (primitive.kind === "box" || primitive.kind === "mesh") {
                    if (primitive.texture)
                        return true;
                }
            }
            return false;
        }
        renderWebGL() {
            if (!this.__batch)
                return;
            this.__batch.render(this.scene, this.camera, this.light, this.dpr);
            if (this.__hasTextured() && this.gl) {
                if (!this.__texturedBatch)
                    this.__texturedBatch = new TexturedBatch(this.gl);
                this.__texturedBatch.render(this.scene, this.camera, this.light);
            }
            this.__projected = projectScene(this.scene, this.camera);
            if (this.__axes)
                this.__axes.update(this.camera, this.scene);
        }
        project(x, y, z) {
            this.camera.update();
            return this.camera.project(x, y, z);
        }
        hitTest(x, y) {
            return hitTest(this.__projected, x, y, this.camera);
        }
        dispose() {
            const gl = this.gl;
            if (this.__batch) {
                this.__batch.dispose();
                this.__batch = null;
            }
            if (this.__texturedBatch) {
                this.__texturedBatch.dispose();
                this.__texturedBatch = null;
            }
            if (this.__axes) {
                this.__axes.dispose();
                this.__axes = null;
            }
            if (this.canvas) {
                if (this.canvas.parentNode)
                    this.canvas.parentNode.removeChild(this.canvas);
                const el = this.el;
                if (el._vislite_webgl_canvas_ === this.canvas)
                    delete el._vislite_webgl_canvas_;
                if (el._vislite_canvas_ === this.canvas)
                    delete el._vislite_canvas_;
            }
            if (gl) {
                try {
                    const ext = gl.getExtension("WEBGL_lose_context");
                    if (ext)
                        ext.loseContext();
                }
                catch (e) {
                    // 上下文丢失失败不影响资源清理
                }
            }
            this.gl = null;
            this.canvas = null;
            this.scene.clear();
            this.__projected = [];
            return this;
        }
    }

    exports.Renderer3D = Renderer3D;
    exports.default = Renderer3D;

    Object.defineProperty(exports, '__esModule', { value: true });

}));
