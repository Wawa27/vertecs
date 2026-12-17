import { assert } from "chai";
import { LineSegments, Scene, Vector3 } from "three";
import {
    ColliderComponent,
    ColliderDebugSystem,
    EcsManager,
    EntityDebuggerSystem,
    Transform,
} from "../../src";

describe("ColliderDebugSystem", () => {
    it("lazily projects local colliders, follows movement and disposes removed outlines", async () => {
        const ecs = new EcsManager();
        const scene = new Scene();
        const toggle = new EntityDebuggerSystem();
        const system = new ColliderDebugSystem(scene, () => toggle.visible);
        await ecs.addSystem(system);
        const collider = new ColliderComponent({
            type: "box",
            size: [1, 2, 3],
            colliderOffset: [0, 1, 0],
        });
        const transform = new Transform([4, 0, 6], undefined, [2, 2, 2]);
        const entity = ecs.createEntity({ components: [collider, transform] });
        const loop = () => system.loop([[collider, transform]], [entity]);
        loop();
        const group = scene.children[0];
        assert.isEmpty(group.children);
        toggle.onKeyDown("p");
        loop();
        const mesh = group.children[0] as LineSegments;
        assert.equal(mesh.geometry.getAttribute("position").count, 24);
        assert.deepEqual(
            mesh.getWorldPosition(new Vector3()).toArray(),
            [4, 2, 6]
        );
        toggle.onKeyDown("p");
        loop();
        assert.isFalse(group.visible);
        transform.setPosition([1, 0, 0]);
        toggle.onKeyDown("p");
        loop();
        assert.isTrue(group.visible);
        assert.lengthOf(group.children, 1);
        assert.deepEqual(
            mesh.getWorldPosition(new Vector3()).toArray(),
            [1, 2, 0]
        );
        collider.read({ type: "sphere", size: [3] });
        loop();
        assert.lengthOf(group.children, 1);
        assert.notStrictEqual(group.children[0], mesh);
        assert.equal(group.children[0].scale.x, 3);
        let disposed = false;
        mesh.geometry.addEventListener("dispose", () => {
            disposed = true;
        });
        entity.removeComponent(ColliderComponent);
        assert.isFalse(disposed);
        assert.isEmpty(group.children);
        await system.stop();
        assert.isTrue(disposed);
        assert.isEmpty(scene.children);
    });
});
