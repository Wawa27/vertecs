import { assert } from "chai";
import { quat, Quat, vec3 } from "ts-gl-matrix";
import { Entity, Transform } from "../../src";

describe("Transform", () => {
    it("should initialize with default values", () => {
        const transform = new Transform();

        assert.deepEqual(transform.position, vec3.fromValues(0, 0, 0));
        assert.deepEqual(transform.rotation, quat.create());
        assert.deepEqual(transform.scaling, vec3.fromValues(1, 1, 1));
    });

    it("should initialize with given translation, rotation, and scaling", () => {
        const translation = vec3.fromValues(1, 2, 3);
        const rotation = quat.fromValues(0, 1, 0, 1);
        const scaling = vec3.fromValues(2, 2, 2);

        const transform = new Transform(translation, rotation, scaling);

        assert.deepEqual(transform.position, translation);
        assert.deepEqual(transform.rotation, rotation);
        assert.deepEqual(transform.scaling, scaling);
    });

    it("keeps world rotation independent of stretch, including under a rotated parent", () => {
        const parent = new Transform();
        const child = new Transform();
        quat.rotateX(parent.rotation, quat.create(), Math.PI / 3);
        quat.rotateZ(child.rotation, quat.create(), Math.PI / 4);
        child.setScale([0.1, 1, 0.1]);
        assert.deepEqual(child.getWorldRotation(), child.rotation);
        child.parent = parent;
        const expected = quat.multiply(
            quat.create(),
            parent.rotation,
            child.rotation
        );
        assert.deepEqual(child.getWorldRotation(), expected);
        child.setScale([0.02, 0.8, 0.02]);
        assert.deepEqual(child.getWorldRotation(), expected);
    });

    it("should translate correctly", () => {
        const transform = new Transform();
        const translation = vec3.fromValues(1, 2, 3);
        transform.translate(translation);

        assert.deepEqual(transform.position, translation);
        assert.isTrue(transform.dirty);
    });

    it("should rotate in the x axis", () => {
        const transform = new Transform();
        const angle = Math.PI / 4;
        transform.rotateX(angle);

        assert.approximately(transform.rotation[0], Math.sin(angle / 2), 1e-6);
        assert.isTrue(transform.dirty);
    });

    describe("World space", () => {
        it("clears the dirty flag after resolving the world matrix", () => {
            const transform = new Transform([3, 0, 0]);
            assert.equal(transform.getWorldPosition()[0], 3);
            assert.isFalse(transform.dirty);
        });

        it("refreshes world position after a direct local position edit", () => {
            const transform = new Transform();
            assert.equal(transform.getWorldPosition()[0], 0);
            const initial = transform.worldRevision;

            transform.position[0] = 9;
            assert.equal(transform.getWorldPosition()[0], 9);
            const updated = transform.worldRevision;
            assert.isAbove(updated, initial);
            assert.equal(transform.worldRevision, updated);
        });

        it("refreshes world rotation after a direct local rotation edit", () => {
            const transform = new Transform();
            assert.deepEqual(transform.getWorldRotation(), Quat.create());
            const initial = transform.worldRevision;

            Quat.set(transform.rotation, 1, 0, 0, 0);
            assert.deepEqual(transform.getWorldRotation(), transform.rotation);
            const updated = transform.worldRevision;
            assert.isAbove(updated, initial);
            assert.equal(transform.worldRevision, updated);
        });

        it("refreshes world scale after a direct local scale edit", () => {
            const transform = new Transform();
            assert.equal(transform.getWorldScale()[1], 1);
            const initial = transform.worldRevision;

            transform.scaling[1] = 3;
            assert.equal(transform.getWorldScale()[1], 3);
            const updated = transform.worldRevision;
            assert.isAbove(updated, initial);
            assert.equal(transform.worldRevision, updated);
        });

        it("refreshes descendants after a direct ancestor edit", () => {
            const root = new Transform();
            const middle = new Transform([2, 0, 0]);
            const leaf = new Transform([3, 0, 0]);
            middle.parent = root;
            leaf.parent = middle;
            assert.equal(leaf.getWorldPosition()[0], 5);
            const initial = leaf.worldRevision;

            root.position[0] = 7;
            assert.equal(leaf.getWorldPosition()[0], 12);
            const updated = leaf.worldRevision;
            assert.isAbove(updated, initial);

            root.position[0] = 9;
            assert.equal(root.getWorldPosition()[0], 9);
            assert.equal(leaf.getWorldPosition()[0], 14);
            assert.isAbove(leaf.worldRevision, updated);
            const resolved = leaf.worldRevision;
            assert.equal(leaf.worldRevision, resolved);
        });

        it("invalidates a descendant after another reader resolves an ancestor", () => {
            const root = new Entity();
            const middle = new Entity();
            const leaf = new Entity();
            const rootTransform = new Transform();
            const transform = new Transform([3, 0, 0]);
            root.addComponent(rootTransform);
            middle.addComponent(new Transform([2, 0, 0]));
            leaf.addComponent(transform);
            root.addChild(middle);
            middle.addChild(leaf);

            assert.equal(transform.getWorldPosition()[0], 5);
            const initial = transform.worldRevision;
            assert.equal(transform.worldRevision, initial);

            rootTransform.setPosition([7, 0, 0]);
            assert.equal(rootTransform.getWorldPosition()[0], 7);
            assert.isFalse(rootTransform.dirty);
            assert.equal(transform.getWorldPosition()[0], 12);
            assert.isAbove(transform.worldRevision, initial);
        });

        it("updates the world position after replacing and detaching a parent", () => {
            const first = new Entity();
            const second = new Entity();
            const child = new Entity();
            first.addComponent(new Transform([5, 0, 0]));
            second.addComponent(new Transform([9, 0, 0]));
            const transform = new Transform([2, 0, 0]);
            child.addComponent(transform);

            child.parent = first;
            assert.equal(transform.getWorldPosition()[0], 7);
            child.parent = second;
            assert.equal(transform.getWorldPosition()[0], 11);
            child.parent = undefined;
            assert.equal(transform.getWorldPosition()[0], 2);
        });

        it("marks a clean transform dirty when assigned an older parent directly", () => {
            const parent = new Transform([5, 0, 0]);
            const child = new Transform([2, 0, 0]);
            const parentRevision = parent.worldRevision;
            assert.isAbove(child.worldRevision, parentRevision);

            child.parent = parent;
            assert.isTrue(child.dirty);
            assert.equal(child.getWorldPosition()[0], 7);

            child.parent = parent;
            assert.isFalse(child.dirty);

            child.parent = undefined;
            assert.isTrue(child.dirty);
            assert.equal(child.getWorldPosition()[0], 2);
        });

        it("should set the correct world position with parent", () => {
            const parentTranslation = vec3.fromValues(1, 2, 3);
            const worldPosition = vec3.fromValues(4, 5, 6);

            const parentEntity = new Entity();
            const childEntity = new Entity();

            parentEntity.addComponent(new Transform(parentTranslation));
            const childTransform = new Transform();
            childEntity.addComponent(childTransform);

            parentEntity.addChild(childEntity);

            childTransform.setWorldPosition(worldPosition);

            const expectedPosition = vec3.fromValues(3, 3, 3);
            assert.deepEqual(childTransform.position, expectedPosition);
            assert.isTrue(childTransform.dirty);
        });

        it("should have the same scale if set in world space twice", () => {
            const parentScale = vec3.fromValues(10, 10, 10);
            const worldScale = vec3.fromValues(1, 1, 1);
            const parentEntity = new Entity();
            const childEntity = new Entity();
            parentEntity.addComponent(
                new Transform(undefined, undefined, parentScale)
            );
            const childTransform = new Transform();
            childEntity.addComponent(childTransform);
            parentEntity.addChild(childEntity);

            childTransform.setWorldScale(worldScale);
            childTransform.setWorldScale(worldScale);

            const expectedScale = vec3.fromValues(0.1, 0.1, 0.1);
            assert.deepEqual(childTransform.scaling, expectedScale);
            assert.isTrue(childTransform.dirty);
        });
    });

    describe("Look at", () => {
        it("should look at the given position", () => {
            const transform = new Transform();
            const position = vec3.fromValues(1, 0, 0);

            transform.lookAt(position);

            assert.isTrue(
                Quat.equals(
                    transform.rotation,
                    Quat.fromEuler(new Quat(), 0, 90, 0)
                )
            );
        });
    });
});
