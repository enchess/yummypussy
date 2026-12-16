import * as THREE from 'three';

/**
 * Minimal loader plugin for KHR_materials_pbrSpecularGlossiness, which three.js no longer ships.
 * Maps it onto MeshStandardMaterial (diffuse -> base colour, 1 - glossiness -> roughness).
 */
export class GLTFSpecGlossPlugin {
  constructor(parser) {
    this.parser = parser;
    this.name = 'KHR_materials_pbrSpecularGlossiness';
  }

  _ext(i) {
    return this.parser.json.materials?.[i]?.extensions?.[this.name];
  }

  getMaterialType(i) {
    return this._ext(i) ? THREE.MeshStandardMaterial : null;
  }

  extendMaterialParams(i, params) {
    const ext = this._ext(i);
    if (!ext) return Promise.resolve();
    const jobs = [];
    const df = ext.diffuseFactor || [1, 1, 1, 1];
    params.color = new THREE.Color().setRGB(df[0], df[1], df[2], THREE.LinearSRGBColorSpace);
    params.opacity = df[3];
    params.roughness = 1 - (ext.glossinessFactor ?? 1);
    params.metalness = 0;
    if (ext.diffuseTexture) jobs.push(this.parser.assignTexture(params, 'map', ext.diffuseTexture, THREE.SRGBColorSpace));
    return Promise.all(jobs);
  }
}
