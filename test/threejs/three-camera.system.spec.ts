import { expect } from "chai";
import { PerspectiveCamera, Vector3, type WebGLRenderer } from "three";
import { vec3 } from "ts-gl-matrix";
import {
    EcsManager,
    ThreeCamera,
    ThreeCameraSystem,
    Transform,
} from "../../src";

describe("ThreeCameraSystem smooth vertical follow", () => {
    it("bounds the camera response to an abrupt target height change", async () => {
        const ecs = new EcsManager();
        const system = new ThreeCameraSystem({} as WebGLRenderer);
        await ecs.addSystem(system);
        const target = ecs.createEntity({ components: [new Transform()] });
        const cameraTransform = new Transform([0, 24, -30]);
        const camera = new ThreeCamera(
            new PerspectiveCamera(),
            target,
            vec3.fromValues(0, 24, -30)
        );
        camera.verticalFollowHalfLifeMs = 120;
        camera.maxVerticalFollowSpeed = 30;
        const cameraEntity = ecs.createEntity({
            components: [camera, cameraTransform],
        });
        const loop = (deltaTime: number) => {
            system.lastUpdateTime = performance.now() - deltaTime;
            system.loop([[camera, cameraTransform]], [cameraEntity]);
        };

        loop(16.67);
        target.getComponent(Transform)!.setWorldPosition([0, 10, 0]);
        loop(16.67);

        expect(cameraTransform.getWorldPosition()[1]).to.be.greaterThan(24);
        expect(cameraTransform.getWorldPosition()[1]).to.be.at.most(24.51);
        expect(camera.camera.getWorldDirection(new Vector3()).y).to.be.lessThan(
            -0.6
        );
    });
});
