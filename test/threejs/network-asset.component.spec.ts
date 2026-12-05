import { expect } from "chai";
import { Group } from "three";
import {
    AssetManager,
    Entity,
    NetworkAssetComponent,
    ThreeObject3DComponent,
    Transform,
} from "../../src";

it("reads an available network asset without attaching a visual", () => {
    const key = "network-asset-data-spec";
    AssetManager.set(
        key,
        new Entity({
            components: [
                new Transform(),
                new ThreeObject3DComponent(new Group()),
            ],
        })
    );
    const component = new NetworkAssetComponent("");
    const entity = new Entity({ components: [component] });
    component.read(key);
    expect(component.write()).to.equal(key);
    expect(entity.children).to.have.lengthOf(0);
});
