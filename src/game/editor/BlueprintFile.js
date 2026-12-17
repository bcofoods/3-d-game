/**
 * 蓝图文件导出的浏览器侧工具：文件名清洗与 Blob 下载。
 * 无状态、不依赖 Store，供编辑器顶栏与机库卡片共用。
 */

/** 把蓝图名清洗成安全的下载文件名（不含扩展名）。 */
export function safeBlueprintFileName(name) {
    const cleaned = String(name || "blueprint")
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60)
    return cleaned || "blueprint"
}

/** 触发浏览器下载一段 JSON 文本。 */
export function downloadBlueprintJson(filename, json) {
    const blob = new Blob([json], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 延迟回收，避免部分浏览器在下载开始前释放 ObjectURL
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}
