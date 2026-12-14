import {
    DynamicDrawUsage,
    InstancedMesh,
    Matrix4,
    Quaternion,
    Vector3,
} from "three";
import type { Mesh, Object3D } from "three";
import { Entity, System } from "../core";
import { Transform } from "../math";
import AssetManager from "./AssetManager";
import ThreeAnimationComponent from "./three-animation.component";
import ThreeInstancedAsset from "./three-instanced-asset.component";
import ThreeObject3DComponent from "./three-object3D.component";

const MAX_MATRIX_UPDATE_RANGES = 32;

type Components = [ThreeInstancedAsset, Transform];
type Part = { mesh: Mesh; localMatrix: Matrix4 };
type Model = { parts: Part[]; castsShadow: boolean };
type Draw = { entity: Entity; mesh: InstancedMesh; part: Part };
type Batch = {
    key: string;
    name: string;
    shadowsEnabled: boolean;
    instances: Instance[];
    draws: Draw[];
};
type Instance = {
    revision?: number;
    modelKey?: string;
    partitionSize?: number;
    shadowsEnabled?: boolean;
    batch?: Batch;
    slot: number;
};
type PartitionAt = (
    x: number,
    z: number,
    modelKey: string,
    partitionSize: number | undefined
) => string | undefined;
type ModelVariant = (
    entity: Entity,
    transform: Transform,
    baseModelKey: string,
    currentModelKey: string | undefined
) => string | undefined;
type ShadowFilter = (
    entity: Entity,
    transform: Transform,
    modelKey: string,
    previouslyEnabled: boolean
) => boolean;
type WorkBudget = {
    beginWork(): void;
    endWork(): void;
    shouldYield(): boolean;
};

/** Creates one render entity per model part and spatial cell. */
export default class ThreeInstancedMeshSystem extends System<Components> {
    readonly #models = new Map<string, Model | undefined>();

    readonly #instances = new Map<Entity, Instance>();

    readonly #batches = new Map<string, Batch>();

    readonly #world = new Matrix4();

    readonly #matrix = new Matrix4();

    readonly #position = new Vector3();

    readonly #rotation = new Quaternion();

    readonly #scale = new Vector3();

    #partitionAt: PartitionAt;

    #modelVariant?: ModelVariant;

    #shadowFilter?: ShadowFilter;

    #workBudget?: WorkBudget;

    #cursor = 0;

    public constructor(cellSize = 128) {
        super([ThreeInstancedAsset, Transform]);
        this.#partitionAt = (x, z) =>
            `instanced-asset:${Math.floor(x / cellSize)}:${Math.floor(z / cellSize)}`;
    }

    /** Choose a spatial group for each position. Undefined temporarily omits it. */
    public setPartition(partitionAt: PartitionAt): void {
        this.#partitionAt = partitionAt;
        this.#instances.forEach((instance) => {
            instance.revision = undefined;
        });
    }

    /** Select a compatible render model, without changing the source entity. */
    public setModelVariant(select?: ModelVariant): void {
        this.#modelVariant = select;
    }

    /** Split casting and non-casting instances without changing their visible model. */
    public setShadowFilter(filter?: ShadowFilter): void {
        this.#shadowFilter = filter;
    }

    /** Share a caller-owned per-frame budget while scanning instances. */
    public setWorkBudget(workBudget?: WorkBudget): void {
        this.#workBudget = workBudget;
    }

    public override onEntityNoLongerEligible(entity: Entity): void {
        const instance = this.#instances.get(entity);
        if (instance) this.#releaseSlot(instance);
        this.#instances.delete(entity);
    }

    public override async onStop(): Promise<void> {
        this.#batches.forEach((batch) => this.#disposeDraws(batch.draws));
        this.#batches.clear();
        this.#instances.clear();
        this.#models.clear();
    }

    protected override onLoop(
        components: Components[],
        entities: Entity[]
    ): void {
        if (!entities.length) {
            this.#cursor = 0;
            return;
        }
        this.#workBudget?.beginWork();
        try {
            let processed = 0;
            while (processed < entities.length) {
                const index = this.#cursor % entities.length;
                this.#updateInstance(entities[index], components[index]);
                this.#cursor = (index + 1) % entities.length;
                processed++;
                if (this.#workBudget?.shouldYield()) break;
            }
        } finally {
            this.#workBudget?.endWork();
        }
    }

    #updateInstance(
        entity: Entity,
        [{ modelKey: baseModelKey, partitionSize }, transform]: Components
    ): void {
        let instance = this.#instances.get(entity);
        const variant = this.#modelVariant?.(
            entity,
            transform,
            baseModelKey,
            instance?.modelKey
        );
        const variantModel = variant ? this.#getModel(variant) : undefined;
        const modelKey = variantModel && variant ? variant : baseModelKey;
        if (!instance) {
            instance = { slot: -1 };
            this.#instances.set(entity, instance);
        }
        const revision = transform.worldRevision;
        const model = variantModel ?? this.#getModel(baseModelKey);
        if (!model) {
            this.#releaseSlot(instance);
            instance.modelKey = undefined;
            return;
        }
        const shadowsEnabled =
            !model.castsShadow ||
            (this.#shadowFilter?.(
                entity,
                transform,
                modelKey,
                instance.shadowsEnabled ?? true
            ) ??
                true);
        if (
            revision === instance.revision &&
            modelKey === instance.modelKey &&
            partitionSize === instance.partitionSize &&
            shadowsEnabled === instance.shadowsEnabled
        )
            return;
        instance.revision = revision;
        instance.modelKey = modelKey;
        instance.partitionSize = partitionSize;
        instance.shadowsEnabled = shadowsEnabled;

        // Match the world-space TRS used by the regular ThreeSystem path.
        const [x, y, z] = transform.getWorldPosition();
        const partition = this.#partitionAt(x, z, modelKey, partitionSize);
        if (partition === undefined) {
            this.#releaseSlot(instance);
            return;
        }
        const [qx, qy, qz, qw] = transform.getWorldRotation();
        const [sx, sy, sz] = transform.getWorldScale();
        const key = JSON.stringify([partition, modelKey, shadowsEnabled]);
        if (instance.batch?.key !== key) {
            this.#releaseSlot(instance);
            let batch = this.#batches.get(key);
            if (!batch) {
                batch = {
                    key,
                    name: `${partition}${shadowsEnabled ? "" : ":shadowless"}/${modelKey}`,
                    shadowsEnabled,
                    instances: [],
                    draws: [],
                };
                this.#batches.set(key, batch);
            }
            instance.batch = batch;
            instance.slot = batch.instances.length;
            batch.instances.push(instance);
            if (
                instance.slot ===
                (batch.draws[0]?.mesh.instanceMatrix.count ?? 0)
            ) {
                this.#resize(
                    batch,
                    model.parts,
                    Math.max(1, instance.slot * 2)
                );
            }
        }

        this.#world.compose(
            this.#position.set(x, y, z),
            this.#rotation.set(qx, qy, qz, qw),
            this.#scale.set(sx, sy, sz)
        );
        const batch = instance.batch!;
        const { slot } = instance;
        batch.draws.forEach(({ mesh, part }) => {
            mesh.setMatrixAt(
                slot,
                this.#matrix.multiplyMatrices(this.#world, part.localMatrix)
            );
            this.#updateDraw(mesh, batch.instances.length, slot);
        });
    }

    #getModel(key: string): Model | undefined {
        if (!this.#models.has(key) && AssetManager.isModelAsset(key)) {
            const parts = readParts(AssetManager.get(key));
            this.#models.set(
                key,
                parts && {
                    parts,
                    castsShadow: parts.some(({ mesh }) => mesh.castShadow),
                }
            );
        }
        return this.#models.get(key);
    }

    #resize(batch: Batch, parts: Part[], capacity: number): void {
        const previous = batch.draws;
        batch.draws = parts.map((part, index) => {
            const source = part.mesh;
            const mesh = new InstancedMesh(
                source.geometry,
                source.material,
                capacity
            );
            mesh.name =
                parts.length === 1 ? batch.name : `${batch.name}/part-${index}`;
            mesh.castShadow = source.castShadow && batch.shadowsEnabled;
            mesh.receiveShadow = source.receiveShadow;
            mesh.layers.mask = source.layers.mask;
            mesh.renderOrder = source.renderOrder;
            mesh.frustumCulled = source.frustumCulled;
            if (previous[index])
                mesh.instanceMatrix.array.set(
                    previous[index].mesh.instanceMatrix.array
                );
            mesh.instanceMatrix.setUsage(DynamicDrawUsage);
            // Three.js only clears partial ranges on updates, not on the initial upload.
            mesh.instanceMatrix.onUpload(() =>
                mesh.instanceMatrix.clearUpdateRanges()
            );
            mesh.count = batch.instances.length;
            const entity = this.ecsManager!.createEntity({
                name: mesh.name,
                components: [new Transform(), new ThreeObject3DComponent(mesh)],
            });
            return { entity, mesh, part };
        });
        this.#disposeDraws(previous);
    }

    #releaseSlot(instance: Instance): void {
        const { batch, slot } = instance;
        if (!batch) return;
        const last = batch.instances.pop()!;
        if (!batch.instances.length) {
            this.#disposeDraws(batch.draws);
            this.#batches.delete(batch.key);
        } else {
            const oldSlot = last.slot;
            if (last !== instance) {
                batch.instances[slot] = last;
                last.slot = slot;
            }
            batch.draws.forEach(({ mesh }) => {
                if (last !== instance) {
                    mesh.getMatrixAt(oldSlot, this.#matrix);
                    mesh.setMatrixAt(slot, this.#matrix);
                }
                this.#updateDraw(
                    mesh,
                    batch.instances.length,
                    last !== instance ? slot : undefined
                );
            });
        }
        instance.batch = undefined;
        instance.slot = -1;
    }

    #updateDraw(mesh: InstancedMesh, count: number, slot?: number): void {
        mesh.count = count;
        mesh.boundingBox = null;
        mesh.boundingSphere = null;
        if (slot !== undefined) {
            const buffer = mesh.instanceMatrix;
            // Keep one full-buffer range until the GPU sees it, even if the batch stays culled.
            if (buffer.updateRanges[0]?.count !== buffer.array.length) {
                if (buffer.updateRanges.length >= MAX_MATRIX_UPDATE_RANGES) {
                    buffer.clearUpdateRanges();
                    buffer.addUpdateRange(0, buffer.array.length);
                } else {
                    buffer.addUpdateRange(slot * 16, 16);
                }
            }
            buffer.needsUpdate = true;
        }
    }

    #disposeDraws(draws: Draw[]): void {
        draws.forEach(({ entity, mesh }) => {
            entity.destroy();
            mesh.dispose(); // Geometry and materials are shared with AssetManager.
        });
    }
}

function readParts(asset: Entity): Part[] | undefined {
    const model = asset.getComponent(ThreeObject3DComponent)?.object3D;
    if (!model || asset.findComponent(ThreeAnimationComponent))
        return undefined;
    const parts: Part[] = [];
    function visit(node: Object3D, localMatrix: Matrix4): boolean {
        if (!node.visible) return true;
        const mesh = node as Mesh;
        if (mesh.isMesh) {
            const materials = Array.isArray(mesh.material)
                ? mesh.material
                : [mesh.material];
            if (
                mesh.type !== "Mesh" ||
                mesh.morphTargetInfluences ||
                mesh.customDepthMaterial ||
                mesh.customDistanceMaterial ||
                materials.some((material) => material.transparent) ||
                !(localMatrix.determinant() > 0)
            )
                return false;
            parts.push({ mesh, localMatrix });
        } else if (
            (node.type !== "Group" && node.type !== "Object3D") ||
            node.renderOrder !== 0
        )
            return false;
        return node.children.every((child) => {
            if (child.matrixAutoUpdate) child.updateMatrix();
            return visit(
                child,
                new Matrix4().multiplyMatrices(localMatrix, child.matrix)
            );
        });
    }
    return visit(model, new Matrix4()) && parts.length ? parts : undefined;
}
