import { defineElement } from "zipaper"
import template from "./index.html"
import style from "./index.scss"
import FlightEngine from "../../game/FlightEngine"
import Hud from "../../game/Hud"

export default defineElement({
    template,
    style: {
        content: style
    },
    // zipaper 0.5：生命周期写在顶层（不支持嵌套 lifecycle）
    created() {
        // created 时模板已挂载，ref 可用
        const stage = this._ref.stage
        const hud = new Hud(stage)
        this._engine = new FlightEngine(stage, hud)
    },
    beforeDestroy() {
        if (this._engine) {
            this._engine.dispose()
            this._engine = null
        }
    }
})
