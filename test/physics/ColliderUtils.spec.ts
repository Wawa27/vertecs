import { assert } from "chai";
import { ColliderComponent, ColliderUtils, Entity } from "../../src";

describe("ColliderUtils.getTop", () => {
    it("returns zero without a collider", () => {
        assert.equal(ColliderUtils.getTop(new Entity()), 0);
    });

    it("uses the radius for spheres and half the height for boxes and cylinders", () => {
        const collider = new ColliderComponent({ type: "sphere", size: [3] });
        const entity = new Entity({ components: [collider] });
        assert.equal(ColliderUtils.getTop(entity), 3);
        collider.shape = {
            type: "box",
            size: [2, 8, 1],
            colliderOffset: [1, -2, 3],
        };
        assert.equal(ColliderUtils.getTop(entity), 2);
        collider.shape = {
            type: "cylinder",
            size: [1, 6],
            colliderOffset: [0, 4, 0],
        };
        assert.equal(ColliderUtils.getTop(entity), 7);
    });
});
