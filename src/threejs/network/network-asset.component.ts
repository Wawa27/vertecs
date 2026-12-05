import { NetworkComponent } from "../../network";
import { Component } from "../../core";

export default class NetworkAssetComponent extends NetworkComponent<string> {
    #assetName: string;

    public constructor(assetName: string) {
        super();
        this.#assetName = assetName;
    }

    accept(data: string): boolean {
        return false;
    }

    isDirty(lastData: string): boolean {
        return false;
    }

    read(assetName: string): void {
        this.#assetName = assetName;
    }

    write(): string {
        return this.#assetName;
    }

    public clone(): Component {
        return new NetworkAssetComponent(this.#assetName);
    }

    public get assetName(): string {
        return this.#assetName;
    }
}
