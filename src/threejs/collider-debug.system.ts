import {
    BoxGeometry,
    CylinderGeometry,
    Group,
    Matrix4,
    EdgesGeometry,
    LineSegments,
    LineBasicMaterial,
    Scene,
    SphereGeometry,
} from "three";
import { Entity, System } from "../core";
import { Transform } from "../math";
import ColliderComponent, {
    type ColliderShape,
} from "../physics/collider.component";

function unitGeometry(shape: ColliderShape) {
    switch (shape.type) {
        case "box":
            return new BoxGeometry();
        case "sphere":
            return new SphereGeometry(1, 12, 8);
        case "cylinder":
            return new CylinderGeometry(1, 1, 1, shape.cylinderSides ?? 16);
        default:
            throw new Error("Unsupported collider shape");
    }
}

type Volume = [ColliderComponent, Transform];
type Outline = {
    mesh: LineSegments<EdgesGeometry, LineBasicMaterial>;
    shape: ColliderShape;
    local: Matrix4;
    revision: number;
};

/** Debug meshes stay outside the entity hierarchy so model bounds are unaffected. */
export default class ColliderDebugSystem extends System<Volume> {
    readonly #group = new Group();

    readonly #geometries = new Map<string, EdgesGeometry>();

    readonly #outlines = new Map<Entity, Outline>();

    public constructor(
        private readonly scene: Scene,
        private readonly enabled: () => boolean,
        private readonly color: (entity: Entity) => number = () => 0xff0000,
        private readonly includes: (entity: Entity) => boolean = () => true
    ) {
        super([ColliderComponent, Transform]);
    }

    public override async onStart(): Promise<void> {
        this.scene.add(this.#group);
    }

    public override onEntityNoLongerEligible(entity: Entity): void {
        this.#removeOutline(entity);
    }

    public override async onStop(): Promise<void> {
        this.#outlines.forEach((_, entity) => this.#removeOutline(entity));
        this.#geometries.forEach((edges) => edges.dispose());
        this.#geometries.clear();
        this.#group.removeFromParent();
    }

    protected onLoop(volumes: Volume[], entities: Entity[]): void {
        this.#group.visible = this.enabled();
        if (!this.#group.visible) return;
        volumes.forEach(([collider, transform], index) => {
            const entity = entities[index];
            let outline = this.#outlines.get(entity);
            if (!this.includes(entity)) {
                if (outline) outline.mesh.visible = false;
                return;
            }
            if (outline && outline.shape !== collider.shape) {
                this.#removeOutline(entity);
                outline = undefined;
            }
            if (!outline) {
                outline = this.#createOutline(
                    collider.shape,
                    this.color(entity)
                );
                this.#outlines.set(entity, outline);
            }
            outline.mesh.visible = true;
            const revision = transform.worldRevision;
            if (outline.revision !== revision) {
                outline.mesh.matrix
                    .fromArray(transform.modelToWorldMatrix)
                    .multiply(outline.local);
                outline.mesh.matrixWorldNeedsUpdate = true;
                outline.revision = revision;
            }
        });
    }

    #createOutline(shape: ColliderShape, color: number): Outline {
        const key =
            shape.type === "cylinder"
                ? `cylinder-${shape.cylinderSides ?? 16}`
                : shape.type;
        let edges = this.#geometries.get(key);
        if (!edges) {
            const geometry = unitGeometry(shape);
            edges = new EdgesGeometry(geometry);
            geometry.dispose();
            this.#geometries.set(key, edges);
        }
        const mesh = new LineSegments(
            edges,
            new LineBasicMaterial({
                color,
                toneMapped: false,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            })
        );
        if (shape.type === "box") mesh.scale.fromArray(shape.size);
        else if (shape.type === "sphere") mesh.scale.setScalar(shape.size[0]);
        else mesh.scale.set(shape.size[0], shape.size[1], shape.size[0]);
        if (shape.colliderOffset) mesh.position.fromArray(shape.colliderOffset);
        if (shape.colliderRotation)
            mesh.quaternion.fromArray(shape.colliderRotation);
        mesh.updateMatrix();
        mesh.matrixAutoUpdate = false;
        mesh.renderOrder = 1;
        this.#group.add(mesh);
        return { shape, mesh, local: mesh.matrix.clone(), revision: -1 };
    }

    #removeOutline(entity: Entity): void {
        const outline = this.#outlines.get(entity);
        if (!outline) return;
        this.#outlines.delete(entity);
        outline.mesh.removeFromParent();
        outline.mesh.material.dispose();
    }
}
