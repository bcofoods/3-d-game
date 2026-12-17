/**
 * M19 蓝图几何构建器注册表（真实放样适配层）。
 *
 * 职责：把 PartLibrary 模板的 `source.geometryKey` 映射到 PlaneGeometry 中
 * 既有的程序化放样函数，供 BlueprintGeometry.bakeBlueprintGeometry 调用。
 *
 * 边界（决策 106/107/110）：
 * - 本文件只做“蓝图 livery → 既有 buildXxx(p) → {vertices, colors, smooth}”
 *   的薄适配，不改变飞行中使用的顶点坐标与颜色结果（同输入同输出）；
 * - 蓝图部件的 transform 由烘焙层统一变换，buildXxx 仍生成机头 -Z 的局部几何；
 * - 部件 params 当前全空（PartLibrary 未定义参数），因此暂用各 buildXxx 的
 *   官方硬编码默认参数；参数化（翼展/后掠/厚度等）落地后再从 ctx.params 读取；
 * - 主翼 / 平尾 / 垂尾已拆为独立放样（buildMainWings / buildHorizontalTail /
 *   buildVerticalTail）并注册；当前一个模板实例对应左右一对。决策 120 起
 *   主翼支持 span 翼展、sweep 后掠增量、thickness 厚度、side 左右与 winglet 小翼高度。
 * - 进气道 / 挂架已抽为独立放样（buildIntakes/buildStores）并注册。
 * - 起落架前 / 主已拆分：gear.nose / gear.main 是复合模板（geometryKeys 复数、
 *   无单数 geometryKey），由同名 templateId builder 返回 { parts:[...] }，
 *   烘焙层展开为“金属支柱 + 轮胎”两个子几何；座舱框架 / 屏幕为 class 内联且
 *   外部视角 opacity=0，暂不注册。
 *
 * 颜色：默认 auto 模式下，未显式改色的部件保留 buildXxx 自带的逐顶点色
 * （雷达罩 / 机背 / 侧条 / 翼根翼尖渐变 / 座舱玻璃）；用户显式改色时烘焙层用单色覆盖。
 * 尾焰 buildFlame 为固定暖色、不读取 livery，因此即使传入涂装也保持原色；
 * 其模板 anchors.flame 目前是占位值（[0,0,-1.4]，实际喷口在 z≈2.5），
 * 仅影响未来试飞 / 特效挂载，不影响本层顶点烘焙，待试飞接入时校准。
 */
import {
    buildFuselage,
    buildMainWings,
    buildHorizontalTail,
    buildVerticalTail,
    buildCanopy,
    buildFlame,
    buildIntakes,
    buildStores,
    buildNoseGearMetal,
    buildMainGearMetal,
    buildNoseWheel,
    buildMainWheels
} from "../PlaneGeometry.js"
import { normalizeLivery } from "../Livery.js"

/**
 * 创建蓝图烘焙用的 geometryBuilders 表。
 *
 * @returns {Record<string, (ctx:object)=>{vertices:number[],colors?:string[],smooth?:boolean}>}
 */
export function createBlueprintGeometryBuilders() {
    return {
        fuselage: ({ livery }) => {
            const p = normalizeLivery(livery)
            const data = buildFuselage(p)
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: true
            }
        },
        // 主翼（左右 + 翼尖小翼）：连续曲面平滑法线；翼根 / 翼尖渐变来自涂装。
        // 决策 120：span；121：sweep；122：thickness；123：side；126：winglet。
        // 缺省均为官方尺寸 / 后掠 / 厚度 / 成对 / 小翼高度。
        mainWings: ({ livery, params }) => {
            const p = normalizeLivery(livery)
            const data = buildMainWings(p, {
                span: params && params.span,
                sweep: params && params.sweep,
                thickness: params && params.thickness,
                side: params && params.side,
                winglet: params && params.winglet
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: true
            }
        },
        // 水平尾翼（左右）。决策 127：span / thickness / side 透传，缺省为官方尺寸。
        horizontalTail: ({ livery, params }) => {
            const p = normalizeLivery(livery)
            const data = buildHorizontalTail(p, {
                span: params && params.span,
                thickness: params && params.thickness,
                side: params && params.side
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: true
            }
        },
        // 垂直尾翼：tailRoot / tailTip（缺省回退 wingRoot / wingTip）。
        // 决策 128：height / thickness 透传，缺省为官方尺寸。
        verticalTail: ({ livery, params }) => {
            const p = normalizeLivery(livery)
            const data = buildVerticalTail(p, {
                height: params && params.height,
                thickness: params && params.thickness,
                chord: params && params.chord
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: true
            }
        },
        // 座舱盖：连续曲面，焊接平滑法线；透明度 0.72 由模板 render.opacity 透传。
        canopy: ({ livery }) => {
            const p = normalizeLivery(livery)
            const data = buildCanopy(p)
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: true
            }
        },
        // 尾焰：圆锥硬边（与飞行中 createPart("flame", ..., 0.5) 的 smooth=false 一致），
        // 固定暖色、不随涂装变化；透明度 0.5 由模板 render.opacity 透传。
        // 决策 119：消费蓝图部件 params.length/radius（倍率），缺省为官方尺寸。
        flame: ({ params }) => {
            const data = buildFlame({
                length: params && params.length,
                radius: params && params.radius
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: false
            }
        },
        // 进气道：左右两个盒体，固定深色、硬边法线；不随涂装变化。
        // 决策 130：length/size；决策 131：side。缺省为官方尺寸 / 成对。
        intakes: ({ params }) => {
            const data = buildIntakes({
                length: params && params.length,
                size: params && params.size,
                side: params && params.side
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: false
            }
        },
        // 翼下挂架 + 导弹：左右各一，固定灰蓝、硬边法线；不随涂装变化。
        // 决策 132：side 透传（both/left/right），缺省成对。
        stores: ({ params }) => {
            const data = buildStores({
                side: params && params.side
            })
            return {
                vertices: data.vertices,
                colors: data.colors,
                smooth: false
            }
        },
        // 前起落架复合件：前支柱（金属）+ 前轮（橡胶），烘焙层展开为两个子几何。
        "gear.nose": () => {
            const metal = buildNoseGearMetal()
            const wheel = buildNoseWheel()
            return {
                parts: [
                    { geometryKey: "noseGearMetal", vertices: metal.vertices, colors: metal.colors, smooth: false },
                    { geometryKey: "noseWheel", vertices: wheel.vertices, colors: wheel.colors, smooth: false }
                ]
            }
        },
        // 主起落架复合件：左右主支柱 + 四个主轮。
        "gear.main": () => {
            const metal = buildMainGearMetal()
            const wheel = buildMainWheels()
            return {
                parts: [
                    { geometryKey: "mainGearMetal", vertices: metal.vertices, colors: metal.colors, smooth: false },
                    { geometryKey: "mainWheels", vertices: wheel.vertices, colors: wheel.colors, smooth: false }
                ]
            }
        }
    }
}
