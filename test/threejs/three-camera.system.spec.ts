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
    it("follows a world anchor without inheriting rotation or lag", async () => {
        const ecs = new EcsManager();
        const system = new ThreeCameraSystem({} as WebGLRenderer);
        await ecs.addSystem(system);
        const root = new Transform();
        const target = ecs.createEntity({ components: [root] });
        const camera = new ThreeCamera(
            new PerspectiveCamera(),
            target,
            vec3.fromValues(0, 24, 30)
        );
        const pose = new Transform();
        const entity = ecs.createEntity({ components: [camera, pose] });
        camera.worldSpaceAnchor = vec3.fromValues(3, 5, 7);
        root.rotateY(Math.PI / 2);
        system.loop([[camera, pose]], [entity]);
        expect(camera.camera.position.toArray()).to.deep.equal([3, 29, 37]);
        expect([...camera.worldSpaceAnchor]).to.deep.equal([3, 5, 7]);
    });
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
