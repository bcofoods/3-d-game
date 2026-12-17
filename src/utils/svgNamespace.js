/**
 * zipaper@0.5.0 兼容补丁：SVG 元素命名空间
 *
 * 背景：zipaper 的 h() 对模板中的每个标签都调用 document.createElement(name)。
 * 而 document.createElement 只会创建 HTML 命名空间的元素，<svg>/<path> 等会变成
 * HTMLUnknownElement：浏览器不绘制图形，fill / stroke / viewBox 等属性也不生效，
 * 表现为大厅品牌、导航、按钮以及编辑器等所有内联 SVG 图标空白。
 *
 * 处理：在应用挂载前包装 document.createElement，对 SVG 标签改用
 * createElementNS。该补丁对 zipaper 静态模板以及 z-if / z-for 动态创建的节点
 * 都生效；元素本身就是正确的 SVG 节点，事件绑定与属性设置不受影响。
 * 若后续升级的 zipaper 官方修复了该问题，可移除本文件及其在 main.js 的引入。
 */

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"

// 常见 SVG 标签：图形、容器、渐变、滤镜、文本与动画等
const SVG_TAGS = new Set([
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "marker",
    "pattern",
    "clipPath",
    "mask",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "image",
    "text",
    "tspan",
    "textPath",
    "foreignObject",
    "linearGradient",
    "radialGradient",
    "stop",
    "filter",
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feFuncA",
    "feFuncB",
    "feFuncG",
    "feFuncR",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feGaussianBlur",
    "feImage",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "feSpecularLighting",
    "feTile",
    "feTurbulence",
    "animate",
    "animateMotion",
    "animateTransform",
    "set",
    "view"
])

export function isSvgTagName(tagName) {
    return (
        typeof tagName === "string" &&
        SVG_TAGS.has(tagName.trim().toLowerCase())
    )
}

export function installSvgNamespacePolyfill(doc = document) {
    if (!doc || doc.__skyRouteSvgNsPatched) return

    const originalCreateElement = doc.createElement.bind(doc)

    doc.createElement = function createElement(tagName, options) {
        if (isSvgTagName(tagName)) {
            return doc.createElementNS(SVG_NAMESPACE, tagName)
        }
        return originalCreateElement(tagName, options)
    }

    doc.__skyRouteSvgNsPatched = true
}

installSvgNamespacePolyfill()
