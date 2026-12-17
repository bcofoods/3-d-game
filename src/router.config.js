import { defineRouter } from "zipaper"

export default defineRouter({
    routers: [{
        path: "/",
        redirect: "/game"
    }, {
        path: "/game",
        component: () => import("./pages/game/index.js"),
    }, {
        path: "/welcome",
        component: () => import("./pages/welcome/index.js"),
    }]
})