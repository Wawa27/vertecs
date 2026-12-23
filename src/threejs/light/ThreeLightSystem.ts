import { Scene } from "three";
import { Entity, System } from "../../core";
import ThreeLightComponent from "./ThreeLightComponent";
import { Transform } from "../../math";
import ThreeObject3DComponent from "../three-object3D.component";
import { SystemConstructor } from "../../core/EcsManager";

export default class ThreeLightSystem extends System<
    [ThreeLightComponent, Transform]
> {
    #scene: Scene;

    public constructor(
        scene: Scene,
        tps?: number,
        dependencies?: SystemConstructor<any>[]
    ) {
        super([ThreeLightComponent, Transform], tps, dependencies);
        this.#scene = scene;
    }

    public onEntityEligible(
        _entity: Entity,
        [lightComponent]: [ThreeLightComponent, Transform]
    ) {
        this.#scene.add(lightComponent.light);

        if (lightComponent.target) {
            // @ts-ignore
            lightComponent.light.target = lightComponent.target.getComponent(
                ThreeObject3DComponent
            )?.object3D;
        }
    }

    public onEntityNoLongerEligible(
        _entity: Entity,
        [lightComponent]: [ThreeLightComponent, Transform]
    ) {
        this.#scene.remove(lightComponent.light);
    }

    protected onLoop(
        components: [ThreeLightComponent, Transform][],
        entities: Entity[],
        deltaTime: number
    ): void {
        for (let i = 0; i < components.length; i++) {
            const [lightComponent, transform] = components[i];

            const worldPosition = transform.getWorldPosition();
            lightComponent.light.position.set(
                worldPosition[0],
                worldPosition[1],
                worldPosition[2]
            );
        }
    }
}
