import SerializableComponent from "../io/serializable.component";

export type ThreeInstancedAssetData =
    | string
    | { modelKey: string; partitionSize?: number };

/** Selects a shared model from AssetManager without owning its render mesh. */
export default class ThreeInstancedAsset extends SerializableComponent<ThreeInstancedAssetData> {
    public constructor(
        public modelKey = "",
        public partitionSize?: number
    ) {
        super();
    }

    public write(): ThreeInstancedAssetData {
        return this.partitionSize === undefined
            ? this.modelKey
            : { modelKey: this.modelKey, partitionSize: this.partitionSize };
    }

    public read(data: ThreeInstancedAssetData): void {
        if (typeof data === "string") {
            this.modelKey = data;
            this.partitionSize = undefined;
            return;
        }
        this.modelKey = data.modelKey;
        this.partitionSize = data.partitionSize;
    }

    public override clone(): ThreeInstancedAsset {
        return new ThreeInstancedAsset(this.modelKey, this.partitionSize);
    }
}
