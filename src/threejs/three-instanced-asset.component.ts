import SerializableComponent from "../io/serializable.component";

/** Selects a shared model from AssetManager without owning its render mesh. */
export default class ThreeInstancedAsset extends SerializableComponent<string> {
    public constructor(public modelKey = "") {
        super();
    }

    public write(): string {
        return this.modelKey;
    }

    public read(modelKey: string): void {
        this.modelKey = modelKey;
    }

    public override clone(): ThreeInstancedAsset {
        return new ThreeInstancedAsset(this.modelKey);
    }
}
