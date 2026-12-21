import type { Entity } from "../core";
import ColliderComponent from "./collider.component";

export default class ColliderUtils {
    /** Local top Y before rotation and scaling, or zero without a collider. */
    public static getTop(entity: Entity): number {
        const shape = entity.getComponent(ColliderComponent)?.shape;
        if (!shape) return 0;

        const halfHeight =
            shape.type === "sphere" ? shape.size[0] : shape.size[1] / 2;
        return (shape.colliderOffset?.[1] ?? 0) + halfHeight;
    }
}
