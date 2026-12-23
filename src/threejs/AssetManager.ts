import { GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    Box3,
    CubeTexture,
    CubeTextureLoader,
    FileLoader,
    Group,
    Mesh,
    MeshStandardMaterial,
    Object3D,
    Texture,
    TextureLoader,
    Vector3,
} from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { Entity } from "../core";
import { Transform } from "../math";
import ThreeObject3DComponent from "./three-object3D.component";
import ThreeAnimationComponent from "./three-animation.component";

const SKYBOX_FACES = ["px", "nx", "py", "ny", "pz", "nz"];

export default class AssetManager {
    static #assets: Map<string, Entity>;

    static #cubeTextures: Map<string, CubeTexture>;

    static gltfLoader: GLTFLoader;

    static fbxLoader: FBXLoader;

    static textureLoader: TextureLoader;

    static cubeTextureLoader: CubeTextureLoader;

    static {
        AssetManager.#assets = new Map();
        AssetManager.#cubeTextures = new Map();
        AssetManager.gltfLoader = new GLTFLoader();
        AssetManager.fbxLoader = new FBXLoader();
        AssetManager.textureLoader = new TextureLoader();
        AssetManager.cubeTextureLoader = new CubeTextureLoader();
    }

    public static async loadGltf(
        url: string,
        assetName: string,
        onProgress?: (loaded: number, total: number) => void
    ) {
        const gltf = await AssetManager.asyncLoadGltf(url, onProgress);

        gltf.scene.animations = gltf.animations;
        gltf.scene.animations.forEach((clip) => {
            clip.name = clip.name.split("|").pop()!;
        });
        gltf.scene.traverse((child) => {
            // @ts-ignore
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
            }
        });

        AssetManager.applyFlatShading(gltf.scene);

        const wrapper = new Group();
        wrapper.add(gltf.scene);

        const box = new Box3().setFromObject(wrapper);
        const size = box.getSize(new Vector3()).length();

        const entity = new Entity();
        entity.addComponent(
            new Transform(undefined, undefined, [2 / size, 2 / size, 2 / size])
        );
        entity.addComponent(new ThreeObject3DComponent(wrapper));
        if (gltf.animations.length > 0) {
            entity.addComponent(new ThreeAnimationComponent());
        }

        this.#assets.set(assetName, entity);
    }

    public static async loadFbx(
        url: string,
        assetName: string,
        onProgress?: (loaded: number, total: number) => void
    ) {
        const group = await AssetManager.asyncLoadFbx(url, onProgress);

        group.updateMatrixWorld();

        AssetManager.sanitizeClipNames(group);

        AssetManager.applyFlatShading(group);

        const wrapper = new Group();
        wrapper.add(group);

        const box = new Box3().setFromObject(wrapper);
        const size = box.getSize(new Vector3()).length();

        const entity = new Entity();
        entity.addComponent(
            new Transform(undefined, undefined, [2 / size, 2 / size, 2 / size])
        );
        entity.addComponent(new ThreeObject3DComponent(wrapper));
        if (group.animations.length > 0) {
            entity.addComponent(new ThreeAnimationComponent());
        }

        this.#assets.set(assetName, entity);
    }

    public static async loadAssets(
        urls: string[],
        onProgress?: (progress: number) => void,
        onActivity?: () => void
    ) {
        const skyboxGroups = new Map<string, string[]>();
        const singleFiles: string[] = [];

        urls.forEach((url) => {
            const parts = url.split("/");
            const fileName = parts[parts.length - 1];
            const name = fileName.replace(/\.[^.]+$/, "");
            const dirName = parts[parts.length - 2];

            if (SKYBOX_FACES.includes(name)) {
                if (!skyboxGroups.has(dirName)) {
                    skyboxGroups.set(dirName, []);
                }
                skyboxGroups.get(dirName)!.push(url);
            } else {
                singleFiles.push(url);
            }
        });

        const total = singleFiles.length + skyboxGroups.size;
        const resourceProgress = new Array(total).fill(0) as number[];
        const reportAggregate = (index: number, value: number) => {
            resourceProgress[index] = Math.max(
                resourceProgress[index]!,
                Math.min(1, value)
            );
            onProgress?.(
                resourceProgress.reduce((sum, progress) => sum + progress, 0) /
                    total
            );
        };
        const monitor = (index: number) => {
            if (!onProgress && !onActivity) return undefined;
            let previous = 0;
            return (loaded: number, bytes: number) => {
                if (loaded <= previous) return;
                previous = loaded;
                onActivity?.();
                if (bytes > 0) reportAggregate(index, loaded / bytes);
            };
        };
        const track = (loader: Promise<unknown>, index: number) =>
            loader.then(() => {
                reportAggregate(index, 1);
            });
        const loaders = singleFiles.map((url, index) => {
            const ext = url.split(".").pop()?.toLowerCase();
            const name = url
                .split("/")
                .pop()!
                .replace(/\.[^.]+$/, "");

            if (ext === "fbx") {
                return track(
                    AssetManager.loadFbx(url, name, monitor(index)),
                    index
                );
            }
            if (ext === "glb" || ext === "gltf") {
                return track(
                    AssetManager.loadGltf(url, name, monitor(index)),
                    index
                );
            }
            return track(
                AssetManager.loadTexture(url, name, monitor(index)),
                index
            );
        });

        Array.from(skyboxGroups.entries()).forEach(
            ([dirName, faceUrls], groupIndex) => {
                const ordered = [
                    faceUrls.find((u) => u.endsWith("/px.png"))!,
                    faceUrls.find((u) => u.endsWith("/nx.png"))!,
                    faceUrls.find((u) => u.endsWith("/py.png"))!,
                    faceUrls.find((u) => u.endsWith("/ny.png"))!,
                    faceUrls.find((u) => u.endsWith("/pz.png"))!,
                    faceUrls.find((u) => u.endsWith("/nz.png"))!,
                ];
                const index = singleFiles.length + groupIndex;
                loaders.push(
                    track(
                        AssetManager.loadCubeTexture(
                            ordered,
                            dirName,
                            monitor(index)
                        ),
                        index
                    )
                );
            }
        );

        await Promise.all(loaders);
    }

    public static async loadTexture(
        url: string,
        assetName: string,
        onProgress?: (loaded: number, total: number) => void
    ) {
        const texture = await AssetManager.loadImages(
            [url],
            (sources) => AssetManager.textureLoader.loadAsync(sources[0]!),
            onProgress
        );

        const entity = new Entity();
        entity.addComponent(new ThreeObject3DComponent(texture as any));

        this.#assets.set(assetName, entity);
    }

    public static async loadCubeTexture(
        urls: string[],
        assetName: string,
        onProgress?: (loaded: number, total: number) => void
    ) {
        const texture = await AssetManager.loadImages(
            urls,
            (sources) => AssetManager.cubeTextureLoader.loadAsync(sources),
            onProgress
        );

        this.#cubeTextures.set(assetName, texture);

        const entity = new Entity();
        entity.addComponent(new ThreeObject3DComponent(texture as any));

        this.#assets.set(assetName, entity);
    }

    public static getCubeTexture(assetName: string): CubeTexture {
        const texture = AssetManager.#cubeTextures.get(assetName);
        if (!texture) {
            throw new Error(`Cube texture not found: ${assetName}`);
        }
        return texture;
    }

    public static getTexture(assetName: string): Texture {
        const asset = AssetManager.#assets.get(assetName);
        const texture = asset?.getComponent(ThreeObject3DComponent)
            ?.object3D as unknown as Texture;
        if (!texture || !texture.isTexture) {
            throw new Error(`Texture not found: ${assetName}`);
        }
        return texture;
    }

    public static get(assetName: string): Entity {
        const asset = AssetManager.#assets.get(assetName);
        if (!asset) {
            throw new Error(`Asset not found ${assetName}`);
        }
        return asset?.clone();
    }

    /**
     * Clones an asset's components and children directly onto an existing
     * entity instead of returning a new one.
     */
    public static applyTo(target: Entity, assetName: string): Entity {
        const asset = AssetManager.#assets.get(assetName);
        if (!asset) {
            throw new Error(`Asset not found ${assetName}`);
        }
        asset.components.forEach((component) => {
            target.addComponent(component.clone());
        });
        asset.children.forEach((child) => {
            target.addChild(child.clone());
        });
        return target;
    }

    public static getAssetNames(): string[] {
        return Array.from(AssetManager.#assets.keys());
    }

    public static isModelAsset(assetName: string): boolean {
        const asset = AssetManager.#assets.get(assetName);
        if (!asset) {
            return false;
        }
        const object3D = asset.getComponent(ThreeObject3DComponent)?.object3D;
        const flagged = object3D as { isMesh?: boolean; isGroup?: boolean };
        return Boolean(flagged && (flagged.isMesh || flagged.isGroup));
    }

    public static set(assetName: string, entity: Entity) {
        return AssetManager.#assets.set(assetName, entity);
    }

    private static asyncLoadGltf = (
        url: string,
        onProgress?: (loaded: number, total: number) => void
    ): Promise<GLTF> =>
        new Promise((resolve, reject) => {
            AssetManager.gltfLoader.load(
                url,
                (data) => resolve(data),
                (event) => onProgress?.(event.loaded, event.total),
                reject
            );
        });

    private static asyncLoadFbx = (
        url: string,
        onProgress?: (loaded: number, total: number) => void
    ): Promise<Group> =>
        new Promise((resolve, reject) => {
            // @ts-ignore
            AssetManager.fbxLoader.load(
                url,
                (data: Group) => {
                    resolve(data); // Resolve the Promise with the loaded object
                },
                (xhr: ProgressEvent) => onProgress?.(xhr.loaded, xhr.total),
                (error: unknown) => {
                    reject(error); // Reject the Promise if there's an error
                }
            );
        });

    private static sanitizeClipNames(group: Group) {
        group.animations.forEach((clip) => {
            clip.name = clip.name.split("|").pop()!;
        });
    }

    private static applyFlatShading(object: Object3D) {
        object.traverse((child) => {
            const mesh = child as Mesh;
            if (!mesh.isMesh) {
                return;
            }
            const materials = Array.isArray(mesh.material)
                ? mesh.material
                : [mesh.material];
            materials.forEach((material) => {
                (material as MeshStandardMaterial).flatShading = true;
                material.needsUpdate = true;
            });
        });
    }

    // Three's image loaders ignore progress events. Download once via
    // FileLoader, then give the normal decoders local URLs for those bytes.
    private static async loadImages<T>(
        urls: string[],
        decode: (sources: string[]) => Promise<T>,
        onProgress?: (loaded: number, total: number) => void
    ): Promise<T> {
        if (!onProgress) return decode(urls);
        const loader = new FileLoader().setResponseType("blob");
        const loaded = urls.map(() => 0);
        const totals = urls.map(() => 0);
        const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
        const blobs = await Promise.all(
            urls.map((url, index) =>
                loader.loadAsync(url, (event) => {
                    loaded[index] = event.loaded;
                    totals[index] = event.total;
                    onProgress(
                        sum(loaded),
                        totals.every((value) => value > 0) ? sum(totals) : 0
                    );
                })
            )
        );
        const sources: string[] = [];
        try {
            // FileLoader's declarations omit the blob response type.
            blobs.forEach((blob) =>
                sources.push(URL.createObjectURL(blob as unknown as Blob))
            );
            return await decode(sources);
        } finally {
            sources.forEach((source) => URL.revokeObjectURL(source));
        }
    }
}
