import NetworkComponent, {
    type DeepReadonly,
} from "../network/network.component";

/** Local coordinates. Box dimensions and cylinder height are full lengths. */
export type ColliderShape = (
    | { type: "box"; size: [number, number, number] }
    | { type: "sphere"; size: [number] }
    | { type: "cylinder"; size: [number, number]; cylinderSides?: number }
) & {
    colliderOffset?: [number, number, number];
    colliderRotation?: [number, number, number, number];
};

function equalValues(a?: readonly number[], b?: readonly number[]): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/** An entity-relative volume independent of rigid-body simulation. */
export default class ColliderComponent extends NetworkComponent<ColliderShape> {
    public constructor(
        public shape: ColliderShape = { type: "box", size: [1, 1, 1] }
    ) {
        super("server");
    }

    public write(): ColliderShape {
        return structuredClone(this.shape);
    }

    public read(shape: ColliderShape): void {
        this.shape = structuredClone(shape);
    }

    public accept(_shape: ColliderShape): boolean {
        return false;
    }

    public isDirty(previous: DeepReadonly<ColliderShape>): boolean {
        const { shape } = this;
        return (
            shape.type !== previous.type ||
            (shape.type === "cylinder" &&
                previous.type === "cylinder" &&
                shape.cylinderSides !== previous.cylinderSides) ||
            !equalValues(shape.size, previous.size) ||
            !equalValues(shape.colliderOffset, previous.colliderOffset) ||
            !equalValues(shape.colliderRotation, previous.colliderRotation)
        );
    }

    public override clone(): ColliderComponent {
        return new ColliderComponent(this.write());
    }
}
