import { expect } from "chai";
import {
    BoxGeometry,
    Group,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
} from "three";
import {
    AssetManager,
    EcsManager,
    Entity,
    ThreeInstancedAsset,
    ThreeInstancedMeshComponent,
    ThreeInstancedMeshSystem,
    ThreeObject3DComponent,
    Transform,
} from "../../src";

it("keeps legacy asset data and carries an optional partition size", () => {
    const legacy = new ThreeInstancedAsset();
    legacy.read("rock_01");
    expect(legacy.write()).to.equal("rock_01");

    const configured = new ThreeInstancedAsset();
    configured.read({ modelKey: "mushroom_01", partitionSize: 512 });
    expect(configured.write()).to.deep.equal({
        modelKey: "mushroom_01",
        partitionSize: 512,
    });
    expect(configured.clone().partitionSize).to.equal(512);
});

it("passes the asset partition size to the spatial partition policy", async () => {
    const asset = "partition-size-spec";
    AssetManager.set(
        asset,
        new Entity({
            components: [
                new ThreeObject3DComponent(
                    new Mesh(new BoxGeometry(), new MeshBasicMaterial())
                ),
            ],
        })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    const selector = new ThreeInstancedAsset(asset, 512);
    const transform = new Transform([10, 0, 20]);
    const entity = ecs.createEntity({ components: [selector, transform] });
    let received: unknown[] = [];
    system.setPartition((...args) => {
        received = args;
        return "wide";
    });
    await ecs.addSystem(system);

    system.loop([[selector, transform]], [entity]);

    expect(received).to.deep.equal([10, 20, asset, 512]);
    await system.stop();
});

it("batches local ECS entities, even without any network asset or callback", async () => {
    const asset = "local-instancing-spec";
    const model = new Group();
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    mesh.position.y = 3;
    model.add(mesh);
    AssetManager.set(
        asset,
        new Entity({ components: [new ThreeObject3DComponent(model)] })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    await ecs.addSystem(system);
    const props = [2, 20].map((x) =>
        ecs.createEntity({
            components: [
                new Transform([x, 7, 0]),
                new ThreeInstancedAsset(asset),
            ],
        })
    );
    const batchDraws = () =>
        ecs.entities.flatMap((entity) => {
            const draw = entity.getComponent(ThreeObject3DComponent)?.object3D;
            return draw instanceof InstancedMesh ? [draw] : [];
        });
    const update = () => {
        const entries = props.filter((entity) =>
            entity.hasComponent(Transform)
        );
        system.loop(
            entries.map((entity) => [
                entity.getComponent(ThreeInstancedAsset)!,
                entity.getComponent(Transform)!,
            ]),
            entries
        );
    };
    update();
    expect(batchDraws()).to.have.lengthOf(1);
    expect(
        ecs.entities.some((entity) =>
            entity.hasComponent(ThreeInstancedMeshComponent)
        )
    ).to.equal(false);
    const [draw] = batchDraws();
    expect(draw.count).to.equal(2);
    expect(draw.geometry).to.equal(mesh.geometry);
    const matrix = new Matrix4();
    draw.getMatrixAt(1, matrix);
    expect(matrix.elements.slice(12, 15)).to.deep.equal([20, 10, 0]);
    props[0].destroy();
    expect(draw.count).to.equal(1);
    draw.getMatrixAt(0, matrix);
    expect(matrix.elements.slice(12, 15)).to.deep.equal([20, 10, 0]);
    let disposed = false;
    draw.addEventListener("dispose", () => {
        disposed = true;
    });
    await system.stop();
    expect(batchDraws()).to.have.lengthOf(0);
    expect(disposed).to.equal(true);
});

it("resumes newly eligible instances across frame budgets", async () => {
    const asset = "budgeted-instancing-spec";
    AssetManager.set(
        asset,
        new Entity({
            components: [
                new ThreeObject3DComponent(
                    new Mesh(new BoxGeometry(), new MeshBasicMaterial())
                ),
            ],
        })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    system.setWorkBudget({
        beginWork() {},
        endWork() {},
        shouldYield: () => true,
    });
    await ecs.addSystem(system);
    const props = [1, 2, 3].map((x) =>
        ecs.createEntity({
            components: [
                new ThreeInstancedAsset(asset),
                new Transform([x, 0, 0]),
            ],
        })
    );
    const components = props.map((entity): [ThreeInstancedAsset, Transform] => [
        entity.getComponent(ThreeInstancedAsset)!,
        entity.getComponent(Transform)!,
    ]);
    const count = () =>
        ecs.entities
            .map(
                (entity) =>
                    entity.getComponent(ThreeObject3DComponent)?.object3D
            )
            .find((object) => object instanceof InstancedMesh)?.count ?? 0;

    system.loop(components, props);
    expect(count()).to.equal(1);
    system.loop(components, props);
    expect(count()).to.equal(2);
    system.loop(components, props);
    expect(count()).to.equal(3);
});

it("keeps stationary shadow-filtered instances visible in the same partition", async () => {
    const key = "shadow-filter-spec";
    const source = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    source.castShadow = true;
    source.receiveShadow = true;
    AssetManager.set(
        key,
        new Entity({ components: [new ThreeObject3DComponent(source)] })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    await ecs.addSystem(system);
    const components: [ThreeInstancedAsset, Transform][] = [2, 20].map((x) => [
        new ThreeInstancedAsset(key),
        new Transform([x, 0, 0]),
    ]);
    const props = components.map((parts) =>
        ecs.createEntity({ components: parts })
    );
    const matrix = new Matrix4();
    const draw = () => {
        system.loop(components, props);
        return ecs.entities
            .flatMap((entity) => {
                const mesh = entity.getComponent(
                    ThreeObject3DComponent
                )?.object3D;
                if (!(mesh instanceof InstancedMesh)) return [];
                expect(mesh.receiveShadow).to.equal(true);
                return Array.from({ length: mesh.count }, (_, slot) => {
                    mesh.getMatrixAt(slot, matrix);
                    return {
                        x: matrix.elements[12],
                        castShadow: mesh.castShadow,
                    };
                });
            })
            .sort((a, b) => a.x - b.x);
    };
    let cutoff = 10;
    try {
        system.setShadowFilter(
            (_entity, transform) => transform.getWorldPosition()[0] < cutoff
        );
        expect(draw()).to.deep.equal([
            { x: 2, castShadow: true },
            { x: 20, castShadow: false },
        ]);
        cutoff = 22;
        expect(draw()).to.deep.equal([
            { x: 2, castShadow: true },
            { x: 20, castShadow: true },
        ]);
        cutoff = 10;
        draw();
        system.setShadowFilter(undefined);
        expect(draw()).to.deep.equal([
            { x: 2, castShadow: true },
            { x: 20, castShadow: true },
        ]);
    } finally {
        await system.stop();
    }
});

it("renames and repartitions the parts of a stationary model when the layout changes", async () => {
    const asset = "multipart-partition-spec";
    const model = new Group().add(
        new Mesh(new BoxGeometry(), new MeshBasicMaterial()),
        new Mesh(new BoxGeometry(), new MeshBasicMaterial())
    );
    AssetManager.set(
        asset,
        new Entity({ components: [new ThreeObject3DComponent(model)] })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    await ecs.addSystem(system);
    const selector = new ThreeInstancedAsset(asset);
    const transform = new Transform([40, 0, 0]);
    const prop = ecs.createEntity({ components: [selector, transform] });
    const drawNames = () =>
        ecs.entities
            .filter(
                (entity) =>
                    entity.getComponent(ThreeObject3DComponent)
                        ?.object3D instanceof InstancedMesh
            )
            .map((entity) => entity.name);
    try {
        system.setPartition(() => "chunk:old");
        system.loop([[selector, transform]], [prop]);
        expect(drawNames()).to.deep.equal([
            `chunk:old/${asset}/part-0`,
            `chunk:old/${asset}/part-1`,
        ]);
        system.setPartition(() => "chunk:new");
        system.loop([[selector, transform]], [prop]);
        expect(drawNames()).to.deep.equal([
            `chunk:new/${asset}/part-0`,
            `chunk:new/${asset}/part-1`,
        ]);
    } finally {
        await system.stop();
    }
});

it("rebatches a stationary instance when its render variant changes", async () => {
    const base = "variant-spec-base";
    const low = "variant-spec-low";
    [base, low].forEach((key) => {
        AssetManager.set(
            key,
            new Entity({
                components: [
                    new ThreeObject3DComponent(
                        new Mesh(new BoxGeometry(), new MeshBasicMaterial())
                    ),
                ],
            })
        );
    });
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    await ecs.addSystem(system);
    const props = [10, 20].map((x) =>
        ecs.createEntity({
            components: [
                new ThreeInstancedAsset(base),
                new Transform([x, 0, 0]),
            ],
        })
    );
    const update = () =>
        system.loop(
            props.map((entity) => [
                entity.getComponent(ThreeInstancedAsset)!,
                entity.getComponent(Transform)!,
            ]),
            props
        );
    const draws = () =>
        ecs.entities.flatMap((entity) => {
            const mesh = entity.getComponent(ThreeObject3DComponent)?.object3D;
            return mesh instanceof InstancedMesh ? [mesh] : [];
        });
    let variant: string | undefined;
    const visited = new Map<Entity, string | undefined>();
    try {
        system.setModelVariant((entity, _transform, _base, previous) => {
            visited.set(entity, previous);
            return entity === props[0] ? variant : undefined;
        });
        update();
        const [full] = draws();
        expect(full.count).to.equal(2);
        variant = low;
        update();
        const reduced = draws().find((mesh) => mesh.name.endsWith(`/${low}`))!;
        expect(reduced.count).to.equal(1);
        expect(full.count).to.equal(1);
        expect(visited.get(props[0])).to.equal(base);
        const matrix = new Matrix4();
        full.getMatrixAt(0, matrix);
        expect(matrix.elements[12]).to.equal(20);
        reduced.getMatrixAt(0, matrix);
        expect(matrix.elements[12]).to.equal(10);
        variant = "variant-spec-missing";
        update();
        expect(visited.get(props[0])).to.equal(low);
        expect(draws()).to.deep.equal([full]);
        expect(full.count).to.equal(2);
    } finally {
        await system.stop();
    }
});

it("bounds offscreen matrix updates and resumes partial uploads after rendering", async () => {
    const asset = "offscreen-update-spec";
    AssetManager.set(
        asset,
        new Entity({
            components: [
                new ThreeObject3DComponent(
                    new Mesh(new BoxGeometry(), new MeshBasicMaterial())
                ),
            ],
        })
    );
    const ecs = new EcsManager();
    const system = new ThreeInstancedMeshSystem();
    await ecs.addSystem(system);
    try {
        const selectors = Array.from(
            { length: 3 },
            () => new ThreeInstancedAsset(asset)
        );
        const transforms = selectors.map(() => new Transform());
        const components = selectors.map(
            (selector, i): [ThreeInstancedAsset, Transform] => [
                selector,
                transforms[i],
            ]
        );
        const props = components.map((entry) =>
            ecs.createEntity({ components: entry })
        );
        const update = () => system.loop(components, props);
        update();
        const draw = ecs.entities
            .map(
                (entity) =>
                    entity.getComponent(ThreeObject3DComponent)?.object3D
            )
            .find((object) => object instanceof InstancedMesh)!;
        const buffer = draw.instanceMatrix;
        buffer.onUploadCallback();
        for (let i = 1; i <= 200; ++i) {
            transforms[1].setPosition([0, i, 0]);
            update();
        }
        expect(buffer.updateRanges).to.deep.equal([
            { start: 0, count: buffer.array.length },
        ]);
        const matrix = new Matrix4();
        draw.getMatrixAt(1, matrix);
        expect(matrix.elements[13]).to.equal(200);
        buffer.onUploadCallback();
        transforms[1].setPosition([0, 201, 0]);
        update();
        expect(buffer.updateRanges).to.deep.equal([{ start: 16, count: 16 }]);
    } finally {
        await system.stop();
    }
});
