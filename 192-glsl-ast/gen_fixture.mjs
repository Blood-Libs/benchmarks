#!/usr/bin/env node
// Deterministic fixture generator + independent GLSL 4.50 / `glsl 7.0.0` AST oracle
// for `_bench/192-glsl-ast`.
//
// Produces `fixture.bin` (~190–215 KiB) containing 24 complete GLSL 4.50 shaders
// framed as length-prefixed `(len: u32_le, utf8_bytes[len])` records:
//   - 4x Skinned PBR / Instanced Vertex Shaders
//   - 4x Fragment PBR / GGX + Clearcoat + Shadow Cascade + IBL Shaders
//   - 4x Raymarching SDF + Volumetric Fog + Soft Shadows Shaders
//   - 4x Post-Processing Bloom / SSAO / Temporal AA / Tonemap Shaders
//   - 4x Compute Prefix-Sum / Bitonic Sort / Parallel Reduction Shaders
//   - 4x Compute FFT / N-Body Particle Simulation Shaders

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// 6 Families x 4 Parameterized Variants = 24 Complete GLSL 4.50 Shaders
// Every shader is strictly valid under both Khronos GLSL 4.50 and `glsl 7.0.0`.
// ---------------------------------------------------------------------------

function genVertexPbr(v) {
  const maxBones = 64 + v * 32;
  const cascades = 3 + (v % 2);
  const morphs = 2 + v;
  const windFreq = (1.25 + v * 0.35).toFixed(2);
  const windAmp = (0.04 + v * 0.015).toFixed(3);
  const lodBias = (0.5 + v * 0.25).toFixed(2);
  const ext = v % 2 === 0
    ? '#extension GL_ARB_separate_shader_objects : enable'
    : '#extension GL_ARB_shader_draw_parameters : enable';

  return `#version 450 core
${ext}
#define MAX_BONES ${maxBones}
#define NUM_CASCADES ${cascades}
#define MORPH_TARGETS ${morphs}
#define WEIGHT_EPS 0.0001
#define WIND_FREQ ${windFreq}
#define WIND_AMP ${windAmp}
#define LOD_BIAS ${lodBias}
#define SQR(x) ((x) * (x))

struct SkinTransform {
    mat4 world;
    mat4 normalMat;
    vec4 sphereBounds;
    uvec4 flags;
};

struct MorphDelta {
    vec4 posDelta;
    vec4 normDelta;
    vec4 tanDelta;
};

struct CascadeBasis {
    mat4 lightVP;
    vec4 splitDepth;
};

layout(std140, binding = 0) uniform CameraFrame {
    mat4 view;
    mat4 proj;
    mat4 viewProj;
    mat4 invView;
    vec4 eyePosTime;
    vec4 windDirStrength;
    vec4 frustumPlanes[6];
    CascadeBasis cascades[NUM_CASCADES];
} u_cam;

layout(std430, binding = 1) readonly buffer SkinPalette {
    SkinTransform items[];
} u_skin;

layout(std430, binding = 2) readonly buffer MorphBuffer {
    MorphDelta deltas[];
} u_morph;

layout(std140, binding = 3) uniform InstanceParams {
    vec4 morphWeights[MORPH_TARGETS];
    vec4 uvScaleOffset;
    uint baseBoneOffset;
    uint vertexCount;
    uint materialIndex;
    uint instanceSeed;
} u_inst;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec4 a_tangent;
layout(location = 3) in vec2 a_uv0;
layout(location = 4) in vec2 a_uv1;
layout(location = 5) in uvec4 a_joints;
layout(location = 6) in vec4 a_weights;
layout(location = 7) in vec4 a_color;

out VSOut {
    vec3 worldPos;
    vec3 worldNormal;
    vec3 worldTangent;
    vec3 worldBitangent;
    vec2 uv0;
    vec2 uv1;
    vec4 vertexColor;
    vec4 cascadeCoords[NUM_CASCADES];
    float viewDepth;
    flat uint materialId;
    flat uint instanceTag;
} vs_out;

invariant gl_Position;

mat3 quatToMat3(vec4 q) {
    float x2 = q.x + q.x;
    float y2 = q.y + q.y;
    float z2 = q.z + q.z;
    float xx = q.x * x2;
    float yy = q.y * y2;
    float zz = q.z * z2;
    float xy = q.x * y2;
    float xz = q.x * z2;
    float yz = q.y * z2;
    float wx = q.w * x2;
    float wy = q.w * y2;
    float wz = q.w * z2;
    return mat3(
        vec3(1.0 - (yy + zz), xy + wz, xz - wy),
        vec3(xy - wz, 1.0 - (xx + zz), yz + wx),
        vec3(xz + wy, yz - wx, 1.0 - (xx + yy))
    );
}

vec4 normalizeWeights(vec4 w) {
    float sum = w.x + w.y + w.z + w.w;
    if (sum < WEIGHT_EPS) {
        return vec4(1.0, 0.0, 0.0, 0.0);
    }
    return w / sum;
}

mat4 computeSkinMatrix(uvec4 joints, vec4 rawWeights, uint baseOff) {
    vec4 w = normalizeWeights(rawWeights);
    uvec4 idx = joints + uvec4(baseOff);
    mat4 m = u_skin.items[idx.x].world * w.x;
    m += u_skin.items[idx.y].world * w.y;
    m += u_skin.items[idx.z].world * w.z;
    m += u_skin.items[idx.w].world * w.w;
    return m;
}

mat3 computeNormalMatrix(uvec4 joints, vec4 rawWeights, uint baseOff) {
    vec4 w = normalizeWeights(rawWeights);
    uvec4 idx = joints + uvec4(baseOff);
    mat3 n = mat3(u_skin.items[idx.x].normalMat) * w.x;
    n += mat3(u_skin.items[idx.y].normalMat) * w.y;
    n += mat3(u_skin.items[idx.z].normalMat) * w.z;
    n += mat3(u_skin.items[idx.w].normalMat) * w.w;
    return n;
}

void applyMorphTargets(uint vid, inout vec3 pos, inout vec3 norm, inout vec3 tanDir) {
    for (int i = 0; i < MORPH_TARGETS; ++i) {
        float w = u_inst.morphWeights[i].x;
        if (abs(w) < WEIGHT_EPS) {
            continue;
        }
        uint slot = uint(i) * u_inst.vertexCount + vid;
        MorphDelta md = u_morph.deltas[slot];
        pos += md.posDelta.xyz * w;
        norm += md.normDelta.xyz * w;
        tanDir += md.tanDelta.xyz * w;
    }
}

vec3 computeWindDisplacement(vec3 worldPos, float weight, float timeSec) {
    vec3 dir = normalize(u_cam.windDirStrength.xyz + vec3(0.0001, 0.0, 0.0));
    float strength = u_cam.windDirStrength.w;
    float phase = dot(worldPos, dir) * WIND_FREQ + timeSec * (1.5 + float(${v}) * 0.2);
    float primary = sin(phase) * WIND_AMP * strength;
    float gust = cos(phase * 2.13 + worldPos.y * 0.75) * (WIND_AMP * 0.35) * strength;
    vec3 lateral = vec3(-dir.z, 0.15 * sin(phase * 0.5), dir.x);
    return (dir * primary + lateral * gust) * clamp(weight, 0.0, 1.0);
}

vec4 evalSurfaceFrame(vec3 pos, vec3 norm, vec4 tanVec, mat4 skinMat, mat3 normMat, out vec3 outN, out vec3 outT, out vec3 outB) {
    vec4 wp = skinMat * vec4(pos, 1.0);
    vec3 n = normalize(normMat * norm);
    vec3 t = normalize(normMat * tanVec.xyz);
    t = normalize(t - n * dot(n, t));
    vec3 b = cross(n, t) * (tanVec.w < 0.0 ? -1.0 : 1.0);
    outN = n;
    outT = t;
    outB = b;
    return wp;
}

float evalFrustumMargin(vec3 wp) {
    float minDist = 10000.0;
    for (int p = 0; p < 6; ++p) {
        vec4 pl = u_cam.frustumPlanes[p];
        float d = dot(pl.xyz, wp) + pl.w;
        minDist = min(minDist, d);
    }
    return minDist;
}

uint hashInstanceTag(uint instId, uint seed) {
    uint x = (instId ^ seed) + 0x9e3779b9u;
    x = (x ^ (x >> 16u)) * 0x85ebca6bu;
    x = (x ^ (x >> 13u)) * 0xc2b2ae35u;
    return x ^ (x >> 16u);
}

void main() {
    uint vid = uint(gl_VertexID);
    uint iid = uint(gl_InstanceID);
    vec3 localPos = a_pos;
    vec3 localNorm = a_normal;
    vec3 localTan = a_tangent.xyz;

    applyMorphTargets(vid, localPos, localNorm, localTan);

    uint boneBase = u_inst.baseBoneOffset + (iid & 15u) * 4u;
    mat4 skinMat = computeSkinMatrix(a_joints, a_weights, boneBase);
    mat3 normMat = computeNormalMatrix(a_joints, a_weights, boneBase);

    vec3 wN = vec3(0.0, 1.0, 0.0);
    vec3 wT = vec3(1.0, 0.0, 0.0);
    vec3 wB = vec3(0.0, 0.0, 1.0);
    vec4 wp = evalSurfaceFrame(localPos, localNorm, vec4(localTan, a_tangent.w), skinMat, normMat, wN, wT, wB);

    vec3 windOffset = computeWindDisplacement(wp.xyz, a_color.a, u_cam.eyePosTime.w);
    wp.xyz += windOffset;

    float margin = evalFrustumMargin(wp.xyz);
    vec4 viewPos = u_cam.view * wp;
    vec4 clipPos = u_cam.proj * viewPos;
    clipPos.z += (margin < -50.0 ? 0.0001 : 0.0);

    vec4 qRot = normalize(vec4(0.0, sin(float(${v}) * 0.1), 0.0, cos(float(${v}) * 0.1)));
    mat3 basisFix = quatToMat3(qRot);

    vs_out.worldPos = wp.xyz;
    vs_out.worldNormal = normalize(basisFix * wN);
    vs_out.worldTangent = normalize(basisFix * wT);
    vs_out.worldBitangent = normalize(basisFix * wB);
    vs_out.uv0 = a_uv0 * u_inst.uvScaleOffset.xy + u_inst.uvScaleOffset.zw;
    vs_out.uv1 = a_uv1;
    vs_out.vertexColor = a_color * vec4(1.0, 1.0, 1.0, clamp(LOD_BIAS, 0.1, 2.0));
    vs_out.viewDepth = -viewPos.z;
    vs_out.materialId = (u_inst.materialIndex + (a_joints.x & 7u)) & 255u;
    vs_out.instanceTag = hashInstanceTag(iid, u_inst.instanceSeed);

    for (int c = 0; c < NUM_CASCADES; ++c) {
        vec3 biased = wp.xyz + vs_out.worldNormal * (0.015 + float(c) * 0.01);
        vs_out.cascadeCoords[c] = u_cam.cascades[c].lightVP * vec4(biased, 1.0);
    }

    gl_Position = clipPos;
}
`;
}

function genFragmentPbr(v) {
  const maxLights = 6 + v * 2;
  const pcfRadius = 1 + (v % 2);
  const cascades = 3 + (v % 2);
  const exposureDef = (1.0 + v * 0.15).toFixed(2);
  const clearcoatIor = (1.45 + v * 0.05).toFixed(2);

  return `#version 450 core
#extension GL_ARB_shading_language_420pack : enable
#define PI 3.14159265
#define INV_PI 0.31830988
#define MAX_LIGHTS ${maxLights}
#define PCF_RADIUS ${pcfRadius}
#define NUM_CASCADES ${cascades}
#define BASE_EXPOSURE ${exposureDef}
#define CLEARCOAT_IOR ${clearcoatIor}
#define SATURATE(x) clamp((x), 0.0, 1.0)
#ifdef ENABLE_CLEARCOAT
#define COAT_WEIGHT 1.0
#else
#define COAT_WEIGHT 0.5
#endif

precision highp float;

struct SurfaceData {
    vec3 albedo;
    vec3 normal;
    vec3 emissive;
    float metallic;
    float roughness;
    float ao;
    float clearcoat;
    float clearcoatRoughness;
};

struct LightSource {
    vec4 posType;
    vec4 dirRange;
    vec4 colorIntensity;
    vec4 spotAngles;
};

struct MaterialPreset {
    vec4 baseTint;
    vec4 roughMetalAoCoat;
    vec4 emissiveFactor;
};

layout(std140, binding = 0) uniform FrameParams {
    vec4 eyePosExposure;
    vec4 ambientTop;
    vec4 ambientBottom;
    vec4 cascadeSplits;
    vec4 shadowTexelSize;
} u_frame;

layout(std140, binding = 1) uniform LightRig {
    LightSource lights[MAX_LIGHTS];
    int lightCount;
    int debugMode;
    float iblIntensity;
    float fogDensity;
} u_rig;

layout(std140, binding = 2) uniform MaterialBlock {
    MaterialPreset presets[4];
} u_mat;

layout(location = 0) in vec3 v_worldPos;
layout(location = 1) in vec3 v_normal;
layout(location = 2) in vec3 v_tangent;
layout(location = 3) in vec3 v_bitangent;
layout(location = 4) in vec2 v_uv;
layout(location = 5) in vec4 v_cascadePos[NUM_CASCADES];
layout(location = 9) in float v_viewDepth;
layout(location = 10) flat in uint v_matId;

layout(location = 0) out vec4 o_color;
layout(location = 1) out vec4 o_normalRough;

uniform sampler2D u_albedoMap;
uniform sampler2D u_normalMap;
uniform sampler2D u_mrMap;
uniform sampler2D u_emissiveMap;
uniform sampler2D u_brdfLut;
uniform samplerCube u_irradianceMap;
uniform samplerCube u_prefilterMap;
uniform sampler2DArrayShadow u_shadowCascades;

float distributionGGX(vec3 N, vec3 H, float roughness) {
    float a = roughness * roughness;
    float a2 = a * a;
    float ndh = max(dot(N, H), 0.0);
    float ndh2 = ndh * ndh;
    float denom = ndh2 * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 0.00001);
}

float geometrySchlickGGX(float ndv, float roughness) {
    float r = roughness + 1.0;
    float k = (r * r) * 0.125;
    return ndv / max(ndv * (1.0 - k) + k, 0.00001);
}

float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
    float ndv = max(dot(N, V), 0.0);
    float ndl = max(dot(N, L), 0.0);
    return geometrySchlickGGX(ndv, roughness) * geometrySchlickGGX(ndl, roughness);
}

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
    float p = clamp(1.0 - cosTheta, 0.0, 1.0);
    float p2 = p * p;
    return F0 + (vec3(1.0) - F0) * (p2 * p2 * p);
}

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
    float p = clamp(1.0 - cosTheta, 0.0, 1.0);
    float p2 = p * p;
    vec3 maxRefl = max(vec3(1.0 - roughness), F0);
    return F0 + (maxRefl - F0) * (p2 * p2 * p);
}

float evalClearcoatLobe(vec3 N, vec3 V, vec3 L, vec3 H, float coatWeight, float coatRough, out float Fcoat) {
    float ndh = max(dot(N, H), 0.0);
    float ldh = max(dot(L, H), 0.0);
    float D = distributionGGX(N, H, max(coatRough, 0.045));
    float f0 = ((CLEARCOAT_IOR - 1.0) / (CLEARCOAT_IOR + 1.0));
    f0 = f0 * f0;
    float t = clamp(1.0 - ldh, 0.0, 1.0);
    float t2 = t * t;
    Fcoat = (f0 + (1.0 - f0) * (t2 * t2 * t)) * coatWeight;
    float vis = 0.25 / max(ldh * ldh, 0.001);
    return D * vis * Fcoat;
}

float sampleShadowCascade(int cascadeIdx, vec4 scPos, float ndl) {
    vec3 proj = scPos.xyz / max(scPos.w, 0.0001);
    proj.xy = proj.xy * 0.5 + 0.5;
    if (proj.z > 1.0 || proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0) {
        return 1.0;
    }
    float bias = max(0.0025 * (1.0 - ndl), 0.0004);
    float sum = 0.0;
    float taps = 0.0;
    for (int dy = -PCF_RADIUS; dy <= PCF_RADIUS; ++dy) {
        for (int dx = -PCF_RADIUS; dx <= PCF_RADIUS; ++dx) {
            vec2 off = vec2(float(dx), float(dy)) * u_frame.shadowTexelSize.xy;
            vec4 coord = vec4(proj.xy + off, float(cascadeIdx), proj.z - bias);
            sum += texture(u_shadowCascades, coord);
            taps += 1.0;
        }
    }
    return sum / max(taps, 1.0);
}

int selectCascade(float depth) {
    if (depth < u_frame.cascadeSplits.x) {
        return 0;
    } else if (depth < u_frame.cascadeSplits.y) {
        return 1;
    } else if (depth < u_frame.cascadeSplits.z && NUM_CASCADES > 2) {
        return 2;
    }
    return NUM_CASCADES - 1;
}

vec3 evalDirectLight(LightSource lt, SurfaceData surf, vec3 V, vec3 F0, float shadowFactor) {
    int kind = int(lt.posType.w);
    vec3 L = vec3(0.0, 1.0, 0.0);
    float atten = 1.0;
    switch (kind) {
        case 0:
            L = normalize(-lt.dirRange.xyz);
            atten = shadowFactor;
            break;
        case 1: {
            vec3 toL = lt.posType.xyz - v_worldPos;
            float dist = length(toL);
            if (dist > lt.dirRange.w) {
                return vec3(0.0);
            }
            L = toL / max(dist, 0.0001);
            float ratio = clamp(1.0 - pow(dist / max(lt.dirRange.w, 0.001), 4.0), 0.0, 1.0);
            atten = (ratio * ratio) / (dist * dist + 1.0);
            break;
        }
        case 2: {
            vec3 toL = lt.posType.xyz - v_worldPos;
            float dist = length(toL);
            if (dist > lt.dirRange.w) {
                return vec3(0.0);
            }
            L = toL / max(dist, 0.0001);
            float theta = dot(L, normalize(-lt.dirRange.xyz));
            float eps = max(lt.spotAngles.x - lt.spotAngles.y, 0.001);
            float cone = clamp((theta - lt.spotAngles.y) / eps, 0.0, 1.0);
            atten = (cone * cone) / (dist * dist + 1.0);
            break;
        }
        default:
            return vec3(0.0);
    }

    float ndl = max(dot(surf.normal, L), 0.0);
    if (ndl <= 0.0) {
        return vec3(0.0);
    }
    vec3 H = normalize(V + L);
    float ndv = max(dot(surf.normal, V), 0.0);
    float NDF = distributionGGX(surf.normal, H, surf.roughness);
    float G = geometrySmith(surf.normal, V, L, surf.roughness);
    vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
    vec3 specular = (NDF * G * F) / max(4.0 * ndv * ndl, 0.0001);
    vec3 kD = (vec3(1.0) - F) * (1.0 - surf.metallic);
    vec3 diffuse = kD * surf.albedo * INV_PI;

    float fCoat = 0.0;
    float coatSpec = evalClearcoatLobe(surf.normal, V, L, H, surf.clearcoat * COAT_WEIGHT, surf.clearcoatRoughness, fCoat);
    vec3 baseLayer = (diffuse + specular) * (1.0 - fCoat);
    vec3 radiance = lt.colorIntensity.rgb * lt.colorIntensity.w * atten;
    return (baseLayer + vec3(coatSpec)) * radiance * ndl;
}

vec3 acesFilmicToneMap(vec3 x) {
    float a = 2.51;
    float b = 0.03;
    float c = 2.43;
    float d = 0.59;
    float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
    vec4 texAlbedo = texture(u_albedoMap, v_uv);
    if (texAlbedo.a < 0.05) {
        discard;
    }

    MaterialPreset preset = u_mat.presets[v_matId & 3u];
    vec3 mrSample = texture(u_mrMap, v_uv).rgb;
    vec3 nTex = texture(u_normalMap, v_uv).xyz * 2.0 - 1.0;
    mat3 tbn = mat3(normalize(v_tangent), normalize(v_bitangent), normalize(v_normal));

    SurfaceData surf;
    surf.albedo = pow(texAlbedo.rgb, vec3(2.2)) * preset.baseTint.rgb;
    surf.normal = normalize(tbn * nTex);
    surf.emissive = texture(u_emissiveMap, v_uv).rgb * preset.emissiveFactor.rgb;
    surf.roughness = clamp(mrSample.g * preset.roughMetalAoCoat.x, 0.04, 1.0);
    surf.metallic = clamp(mrSample.b * preset.roughMetalAoCoat.y, 0.0, 1.0);
    surf.ao = clamp(mrSample.r * preset.roughMetalAoCoat.z, 0.0, 1.0);
    surf.clearcoat = clamp(preset.roughMetalAoCoat.w, 0.0, 1.0);
    surf.clearcoatRoughness = clamp(surf.roughness * 0.5 + 0.05, 0.04, 1.0);

    vec3 V = normalize(u_frame.eyePosExposure.xyz - v_worldPos);
    vec3 F0 = mix(vec3(0.04), surf.albedo, surf.metallic);
    int cIdx = selectCascade(v_viewDepth);
    float mainNdl = max(dot(surf.normal, normalize(-u_rig.lights[0].dirRange.xyz)), 0.0);
    float shadow = sampleShadowCascade(cIdx, v_cascadePos[cIdx], mainNdl);

    vec3 Lo = vec3(0.0);
    int count = min(u_rig.lightCount, MAX_LIGHTS);
    for (int i = 0; i < count; ++i) {
        float sf = (i == 0) ? shadow : 1.0;
        Lo += evalDirectLight(u_rig.lights[i], surf, V, F0, sf);
    }

    vec3 R = reflect(-V, surf.normal);
    float ndv = max(dot(surf.normal, V), 0.0);
    vec3 F_ibl = fresnelSchlickRoughness(ndv, F0, surf.roughness);
    vec3 kD_ibl = (vec3(1.0) - F_ibl) * (1.0 - surf.metallic);
    vec3 irradiance = texture(u_irradianceMap, surf.normal).rgb;
    vec3 prefiltered = textureLod(u_prefilterMap, R, surf.roughness * 5.0).rgb;
    vec2 brdf = texture(u_brdfLut, vec2(ndv, surf.roughness)).rg;
    vec3 ambient = (kD_ibl * irradiance * surf.albedo + prefiltered * (F_ibl * brdf.x + brdf.y)) * surf.ao * u_rig.iblIntensity;

    vec3 hemi = mix(u_frame.ambientBottom.rgb, u_frame.ambientTop.rgb, surf.normal.y * 0.5 + 0.5);
    vec3 color = Lo + ambient + hemi * surf.albedo * 0.08 * surf.ao + surf.emissive;

    float fogAmount = 1.0 - exp(-v_viewDepth * u_rig.fogDensity);
    color = mix(color, u_frame.ambientTop.rgb, clamp(fogAmount, 0.0, 0.9));

    vec3 mapped = acesFilmicToneMap(color * u_frame.eyePosExposure.w * BASE_EXPOSURE);
    vec3 srgb = pow(mapped, vec3(1.0 / 2.2));

    if (u_rig.debugMode == 1) {
        srgb = surf.normal * 0.5 + 0.5;
    } else if (u_rig.debugMode == 2) {
        srgb = vec3(surf.roughness, surf.metallic, surf.ao);
    } else if (u_rig.debugMode == 3) {
        srgb = vec3(shadow);
    }

    o_color = vec4(srgb, texAlbedo.a);
    o_normalRough = vec4(surf.normal * 0.5 + 0.5, surf.roughness);
}
`;
}

function genRaymarchSdf(v) {
  const maxSteps = 64 + v * 16;
  const volSteps = 16 + v * 4;
  const shadowSteps = 24 + v * 4;
  const maxDist = (96.0 + v * 24.0).toFixed(1);
  const eps = (0.001 / (1 + v)).toFixed(6);

  return `#version 450 core
#define MAX_STEPS ${maxSteps}
#define VOL_STEPS ${volSteps}
#define SHADOW_STEPS ${shadowSteps}
#define MAX_DIST ${maxDist}
#define SURF_EPS ${eps}
#define PI 3.14159265

struct Ray {
    vec3 origin;
    vec3 dir;
    float tMin;
    float tMax;
};

struct HitRecord {
    float dist;
    int matId;
    vec3 pos;
    vec3 normal;
};

struct VolumeSample {
    vec3 scatter;
    float transmittance;
};

layout(std140, binding = 0) uniform RayUniforms {
    vec4 camOriginTime;
    vec4 camForwardFov;
    vec4 camRightAspect;
    vec4 camUpExposure;
    vec4 sunDirIntensity;
    vec4 fogColorDensity;
    vec4 shapeParams[4];
} u_ray;

layout(location = 0) in vec2 v_uv;
layout(location = 0) out vec4 o_fragColor;

mat2 rot2D(float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return mat2(c, -s, s, c);
}

float sdSphere(vec3 p, float r) {
    return length(p) - r;
}

float sdBox(vec3 p, vec3 b) {
    vec3 q = abs(p) - b;
    return length(max(q, vec3(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

float sdTorus(vec3 p, vec2 t) {
    vec2 q = vec2(length(p.xz) - t.x, p.y);
    return length(q) - t.y;
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
    vec3 pa = p - a;
    vec3 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    return length(pa - ba * h) - r;
}

float sdOctahedron(vec3 p, float s) {
    vec3 q = abs(p);
    float m = q.x + q.y + q.z - s;
    vec3 k = vec3(0.0);
    if (3.0 * q.x < m) {
        k = q.xyz;
    } else if (3.0 * q.y < m) {
        k = q.yzx;
    } else if (3.0 * q.z < m) {
        k = q.zxy;
    } else {
        return m * 0.57735027;
    }
    float t = clamp(0.5 * (k.z - k.y + s), 0.0, s);
    return length(vec3(k.x, k.y - s + t, k.z - t));
}

float opSmoothUnion(float d1, float d2, float k) {
    float h = clamp(0.5 + 0.5 * (d2 - d1) / k, 0.0, 1.0);
    return mix(d2, d1, h) - k * h * (1.0 - h);
}

float opSmoothSub(float d1, float d2, float k) {
    float h = clamp(0.5 - 0.5 * (d2 + d1) / k, 0.0, 1.0);
    return mix(d2, -d1, h) + k * h * (1.0 - h);
}

vec2 minMat(vec2 a, vec2 b) {
    return a.x < b.x ? a : b;
}

float fbmNoise(vec3 p) {
    float acc = 0.0;
    float amp = 0.5;
    vec3 q = p;
    for (int i = 0; i < 4; ++i) {
        vec3 s = sin(q * 1.7 + vec3(float(i) * 1.3));
        acc += amp * (s.x * s.y * s.z * 0.5 + 0.5);
        q = q * 2.03 + vec3(1.7, 9.2, 4.1);
        amp *= 0.5;
    }
    return acc;
}

vec2 mapScene(vec3 p) {
    float t = u_ray.camOriginTime.w;
    vec2 res = vec2(p.y + 0.5 * sin(p.x * 0.25) * cos(p.z * 0.25), 1.0);

    vec3 p1 = p - vec3(0.0, 0.9 + 0.25 * sin(t), 0.0);
    p1.xz = rot2D(t * 0.4 + float(${v}) * 0.5) * p1.xz;
    float core = opSmoothUnion(
        sdSphere(p1, u_ray.shapeParams[0].x),
        sdBox(p1 - vec3(0.65, 0.0, 0.0), u_ray.shapeParams[0].yzw),
        0.35
    );
    float hollow = sdOctahedron(p1, 0.85);
    float hero = opSmoothSub(hollow * 0.6, core, 0.15);
    res = minMat(res, vec2(hero, 2.0));

    vec3 p2 = p - vec3(-2.4, 0.75, 1.2);
    p2.xy = rot2D(t * 0.7) * p2.xy;
    float ring = sdTorus(p2, vec2(0.85, 0.22));
    res = minMat(res, vec2(ring, 3.0));

    vec3 p3 = p - vec3(2.3, 0.4, -1.1);
    float pillar = sdCapsule(p3, vec3(0.0, -0.4, 0.0), vec3(0.0, 1.8, 0.0), 0.35);
    res = minMat(res, vec2(pillar, 4.0));

    vec3 rep = p;
    rep.xz = mod(rep.xz + 6.0, 12.0) - 6.0;
    float stones = sdBox(rep - vec3(3.5, 0.2, 3.5), vec3(0.45, 0.55, 0.45));
    res = minMat(res, vec2(stones, 5.0));

    return res;
}

vec3 calcNormal(vec3 p) {
    vec2 e = vec2(0.001, -0.001);
    return normalize(
        e.xyy * mapScene(p + e.xyy).x +
        e.yyx * mapScene(p + e.yyx).x +
        e.yxy * mapScene(p + e.yxy).x +
        e.xxx * mapScene(p + e.xxx).x
    );
}

float calcSoftShadow(vec3 ro, vec3 rd, float mint, float maxt, float k) {
    float res = 1.0;
    float t = mint;
    float ph = 1e10;
    int steps = 0;
    while (steps < SHADOW_STEPS && t < maxt) {
        float h = mapScene(ro + rd * t).x;
        if (h < SURF_EPS) {
            return 0.0;
        }
        float y = h * h / (2.0 * ph);
        float d = sqrt(max(h * h - y * y, 0.0));
        res = min(res, k * d / max(0.0001, t - y));
        ph = h;
        t += clamp(h, 0.02, 0.35);
        steps++;
    }
    return clamp(res, 0.0, 1.0);
}

float calcAO(vec3 pos, vec3 nor) {
    float occ = 0.0;
    float sca = 1.0;
    for (int i = 0; i < 5; ++i) {
        float h = 0.02 + 0.14 * float(i);
        float d = mapScene(pos + h * nor).x;
        occ += (h - d) * sca;
        sca *= 0.75;
    }
    return clamp(1.0 - 2.4 * occ, 0.0, 1.0);
}

VolumeSample marchVolume(Ray ray, float hitDist) {
    float dist = min(hitDist, MAX_DIST * 0.65);
    float dt = dist / float(VOL_STEPS);
    float tr = 1.0;
    vec3 lightAcc = vec3(0.0);
    vec3 sunDir = normalize(u_ray.sunDirIntensity.xyz);
    for (int i = 0; i < VOL_STEPS; ++i) {
        float t = (float(i) + 0.5) * dt;
        vec3 p = ray.origin + ray.dir * t;
        float heightFalloff = exp(-max(p.y, 0.0) * 0.35);
        float dens = fbmNoise(p * 0.35 + vec3(0.0, 0.0, u_ray.camOriginTime.w * 0.15)) * heightFalloff * u_ray.fogColorDensity.w;
        if (dens > 0.001) {
            float shadow = calcSoftShadow(p, sunDir, 0.1, 12.0, 6.0);
            float phase = 0.25 + 0.75 * pow(max(dot(ray.dir, sunDir), 0.0), 4.0);
            lightAcc += tr * dens * dt * (u_ray.fogColorDensity.rgb * 0.35 + vec3(1.0, 0.88, 0.72) * shadow * phase);
            tr *= exp(-dens * dt * 1.4);
            if (tr < 0.02) {
                break;
            }
        }
    }
    VolumeSample vs;
    vs.scatter = lightAcc;
    vs.transmittance = tr;
    return vs;
}

vec3 materialAlbedo(int matId, vec3 p) {
    switch (matId) {
        case 1: {
            float chk = mod(floor(p.x) + floor(p.z), 2.0);
            return mix(vec3(0.22, 0.24, 0.28), vec3(0.38, 0.41, 0.45), chk);
        }
        case 2:
            return vec3(0.85, 0.32, 0.18);
        case 3:
            return vec3(0.20, 0.65, 0.82);
        case 4:
            return vec3(0.75, 0.70, 0.55);
        default:
            return vec3(0.55, 0.55, 0.58);
    }
}

void main() {
    vec2 ndc = v_uv * 2.0 - 1.0;
    float tanHalfFov = tan(u_ray.camForwardFov.w * 0.5);
    vec3 rd = normalize(
        u_ray.camForwardFov.xyz +
        u_ray.camRightAspect.xyz * (ndc.x * u_ray.camRightAspect.w * tanHalfFov) +
        u_ray.camUpExposure.xyz * (ndc.y * tanHalfFov)
    );
    Ray ray;
    ray.origin = u_ray.camOriginTime.xyz;
    ray.dir = rd;
    ray.tMin = 0.01;
    ray.tMax = MAX_DIST;

    float t = ray.tMin;
    int hitMat = -1;
    for (int i = 0; i < MAX_STEPS; ++i) {
        vec2 m = mapScene(ray.origin + ray.dir * t);
        if (m.x < SURF_EPS) {
            hitMat = int(m.y);
            break;
        }
        t += m.x;
        if (t > ray.tMax) {
            break;
        }
    }

    vec3 sunDir = normalize(u_ray.sunDirIntensity.xyz);
    vec3 sky = mix(vec3(0.45, 0.62, 0.88), vec3(0.12, 0.24, 0.52), clamp(rd.y * 0.8 + 0.2, 0.0, 1.0));
    sky += vec3(1.0, 0.85, 0.65) * pow(max(dot(rd, sunDir), 0.0), 48.0);

    vec3 col = sky;
    if (hitMat > 0) {
        HitRecord hr;
        hr.dist = t;
        hr.matId = hitMat;
        hr.pos = ray.origin + ray.dir * t;
        hr.normal = calcNormal(hr.pos);

        vec3 baseCol = materialAlbedo(hr.matId, hr.pos);
        float sh = calcSoftShadow(hr.pos + hr.normal * 0.005, sunDir, 0.02, 24.0, 16.0);
        float ao = calcAO(hr.pos, hr.normal);
        float ndl = max(dot(hr.normal, sunDir), 0.0);
        vec3 H = normalize(sunDir - ray.dir);
        float spec = pow(max(dot(hr.normal, H), 0.0), 32.0) * sh;
        vec3 bounce = vec3(0.14, 0.18, 0.24) * max(hr.normal.y * 0.5 + 0.5, 0.0) * ao;
        col = baseCol * (vec3(1.0, 0.94, 0.84) * ndl * sh * u_ray.sunDirIntensity.w + bounce) + vec3(spec * 0.4);
        float fogT = 1.0 - exp(-0.0008 * t * t);
        col = mix(col, sky, clamp(fogT, 0.0, 1.0));
    }

    VolumeSample vol = marchVolume(ray, hitMat > 0 ? t : MAX_DIST);
    col = col * vol.transmittance + vol.scatter;
    col = col * u_ray.camUpExposure.w;
    col = col / (col + vec3(1.0));
    o_fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}
`;
}

function genPostProcess(v) {
  const ssaoSamples = 12 + v * 4;
  const bloomKnee = (0.35 + v * 0.1).toFixed(2);
  const bloomThresh = (1.0 + v * 0.2).toFixed(2);
  const passDefault = v % 4;

  return `#version 450 core
#extension GL_ARB_texture_gather : enable
#define SSAO_SAMPLES ${ssaoSamples}
#define BLOOM_KNEE ${bloomKnee}
#define BLOOM_THRESH ${bloomThresh}
#define DEFAULT_PASS ${passDefault}

struct PostConfig {
    vec4 texelSizeInv;
    vec4 bloomParams;
    vec4 ssaoParams;
    vec4 colorGradeLift;
    vec4 colorGradeGain;
    mat4 invProj;
    mat4 proj;
};

struct BilateralSample {
    vec3 color;
    float weight;
};

layout(std140, binding = 0) uniform PostUBO {
    PostConfig cfg;
    vec4 hemisphereKernel[SSAO_SAMPLES];
    int passMode;
    float taaBlend;
    float sharpenAmount;
    float vignetteStrength;
} u_post;

layout(location = 0) in vec2 v_uv;
layout(location = 0) out vec4 o_rgba;

uniform sampler2D u_colorTex;
uniform sampler2D u_depthTex;
uniform sampler2D u_normalTex;
uniform sampler2D u_historyTex;
uniform sampler2D u_bloomTex;
uniform sampler2D u_velocityTex;

float luminance(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float karisWeight(vec3 c) {
    return 1.0 / (1.0 + luminance(c));
}

vec3 rgbToYCoCg(vec3 c) {
    return vec3(
        0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
        0.5 * c.r - 0.5 * c.b,
        -0.25 * c.r + 0.5 * c.g - 0.25 * c.b
    );
}

vec3 yCoCgToRgb(vec3 ycc) {
    float t = ycc.x - ycc.z;
    return vec3(t + ycc.y, ycc.x + ycc.z, t - ycc.y);
}

vec3 reconstructViewPos(vec2 uv, float depth) {
    vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 vp = u_post.cfg.invProj * clip;
    return vp.xyz / max(vp.w, 0.0001);
}

vec3 evalBloomPrefilter(vec3 c) {
    float br = max(c.r, max(c.g, c.b));
    float knee = BLOOM_THRESH * BLOOM_KNEE;
    float soft = br - BLOOM_THRESH + knee;
    soft = clamp(soft, 0.0, 2.0 * knee);
    soft = soft * soft / max(4.0 * knee, 0.0001);
    float contrib = max(soft, br - BLOOM_THRESH) / max(br, 0.0001);
    return c * clamp(contrib, 0.0, 8.0);
}

vec3 downsample13Tap(vec2 uv) {
    vec2 ts = u_post.cfg.texelSizeInv.xy;
    vec3 a = texture(u_colorTex, uv + ts * vec2(-2.0,  2.0)).rgb;
    vec3 b = texture(u_colorTex, uv + ts * vec2( 0.0,  2.0)).rgb;
    vec3 c = texture(u_colorTex, uv + ts * vec2( 2.0,  2.0)).rgb;
    vec3 d = texture(u_colorTex, uv + ts * vec2(-2.0,  0.0)).rgb;
    vec3 e = texture(u_colorTex, uv).rgb;
    vec3 f = texture(u_colorTex, uv + ts * vec2( 2.0,  0.0)).rgb;
    vec3 g = texture(u_colorTex, uv + ts * vec2(-2.0, -2.0)).rgb;
    vec3 h = texture(u_colorTex, uv + ts * vec2( 0.0, -2.0)).rgb;
    vec3 i = texture(u_colorTex, uv + ts * vec2( 2.0, -2.0)).rgb;
    vec3 j = texture(u_colorTex, uv + ts * vec2(-1.0,  1.0)).rgb;
    vec3 k = texture(u_colorTex, uv + ts * vec2( 1.0,  1.0)).rgb;
    vec3 l = texture(u_colorTex, uv + ts * vec2(-1.0, -1.0)).rgb;
    vec3 m = texture(u_colorTex, uv + ts * vec2( 1.0, -1.0)).rgb;

    vec3 g0 = (j + k + l + m) * 0.25;
    vec3 g1 = (a + b + d + e) * 0.25;
    vec3 g2 = (b + c + e + f) * 0.25;
    vec3 g3 = (d + e + g + h) * 0.25;
    vec3 g4 = (e + f + h + i) * 0.25;

    float w0 = karisWeight(g0) * 0.5;
    float w1 = karisWeight(g1) * 0.125;
    float w2 = karisWeight(g2) * 0.125;
    float w3 = karisWeight(g3) * 0.125;
    float w4 = karisWeight(g4) * 0.125;
    return (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 0.0001);
}

vec3 upsampleTent9Tap(vec2 uv) {
    vec2 ts = u_post.cfg.texelSizeInv.xy * u_post.cfg.bloomParams.x;
    float weights[9] = float[9](1.0, 2.0, 1.0, 2.0, 4.0, 2.0, 1.0, 2.0, 1.0);
    vec2 offs[9] = vec2[9](
        vec2(-1.0,  1.0), vec2(0.0,  1.0), vec2(1.0,  1.0),
        vec2(-1.0,  0.0), vec2(0.0,  0.0), vec2(1.0,  0.0),
        vec2(-1.0, -1.0), vec2(0.0, -1.0), vec2(1.0, -1.0)
    );
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 9; ++i) {
        acc += texture(u_bloomTex, uv + offs[i] * ts).rgb * weights[i];
    }
    return acc * (1.0 / 16.0);
}

float computeSSAO(vec2 uv) {
    float depth = texture(u_depthTex, uv).r;
    if (depth >= 0.9999) {
        return 1.0;
    }
    vec3 fragPos = reconstructViewPos(uv, depth);
    vec3 normal = normalize(texture(u_normalTex, uv).xyz * 2.0 - 1.0);
    float angle = fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
    vec3 randVec = normalize(vec3(cos(angle), sin(angle), 0.0));
    vec3 tangent = normalize(randVec - normal * dot(randVec, normal));
    vec3 bitangent = cross(normal, tangent);
    mat3 tbn = mat3(tangent, bitangent, normal);

    float radius = u_post.cfg.ssaoParams.x;
    float bias = u_post.cfg.ssaoParams.y;
    float occ = 0.0;
    for (int i = 0; i < SSAO_SAMPLES; ++i) {
        vec3 samplePos = fragPos + (tbn * u_post.hemisphereKernel[i].xyz) * radius;
        vec4 offset = u_post.cfg.proj * vec4(samplePos, 1.0);
        offset.xyz /= max(offset.w, 0.0001);
        offset.xy = offset.xy * 0.5 + 0.5;
        float sampleDepth = reconstructViewPos(offset.xy, texture(u_depthTex, offset.xy).r).z;
        float rangeCheck = smoothstep(0.0, 1.0, radius / max(abs(fragPos.z - sampleDepth), 0.0001));
        occ += (sampleDepth >= samplePos.z + bias ? 1.0 : 0.0) * rangeCheck;
    }
    return pow(clamp(1.0 - occ / float(SSAO_SAMPLES), 0.0, 1.0), u_post.cfg.ssaoParams.z);
}

vec3 resolveTAA(vec2 uv) {
    vec2 ts = u_post.cfg.texelSizeInv.xy;
    vec2 vel = texture(u_velocityTex, uv).rg;
    vec2 prevUv = uv - vel;
    vec3 cur = rgbToYCoCg(texture(u_colorTex, uv).rgb);
    vec3 m1 = cur;
    vec3 m2 = cur * cur;
    for (int dy = -1; dy <= 1; ++dy) {
        for (int dx = -1; dx <= 1; ++dx) {
            if (dx == 0 && dy == 0) {
                continue;
            }
            vec3 s = rgbToYCoCg(texture(u_colorTex, uv + vec2(float(dx), float(dy)) * ts).rgb);
            m1 += s;
            m2 += s * s;
        }
    }
    vec3 mean = m1 * (1.0 / 9.0);
    vec3 sigma = sqrt(max(m2 * (1.0 / 9.0) - mean * mean, vec3(0.0)));
    vec3 boxMin = mean - sigma * 1.25;
    vec3 boxMax = mean + sigma * 1.25;

    vec3 hist = rgbToYCoCg(texture(u_historyTex, clamp(prevUv, vec2(0.0), vec2(1.0))).rgb);
    hist = clamp(hist, boxMin, boxMax);
    bool offscreen = prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0;
    float alpha = offscreen ? 1.0 : clamp(u_post.taaBlend, 0.02, 1.0);
    return yCoCgToRgb(mix(hist, cur, alpha));
}

vec3 applyColorGrade(vec3 c, vec2 uv) {
    vec3 graded = c * u_post.cfg.colorGradeGain.rgb + u_post.cfg.colorGradeLift.rgb;
    vec2 centered = uv * 2.0 - 1.0;
    float vig = 1.0 - dot(centered, centered) * u_post.vignetteStrength;
    return max(graded * clamp(vig, 0.2, 1.0), vec3(0.0));
}

void main() {
    int mode = u_post.passMode >= 0 ? u_post.passMode : DEFAULT_PASS;
    vec3 outRgb = vec3(0.0);
    switch (mode) {
        case 0:
            outRgb = evalBloomPrefilter(downsample13Tap(v_uv));
            break;
        case 1:
            outRgb = upsampleTent9Tap(v_uv);
            break;
        case 2: {
            float ao = computeSSAO(v_uv);
            outRgb = vec3(ao);
            break;
        }
        default: {
            vec3 taa = resolveTAA(v_uv);
            vec3 bloom = upsampleTent9Tap(v_uv) * u_post.cfg.bloomParams.y;
            float ao = computeSSAO(v_uv);
            vec3 combined = taa * mix(1.0, ao, 0.35) + bloom;
            outRgb = applyColorGrade(combined, v_uv);
            break;
        }
    }
    o_rgba = vec4(outRgb, 1.0);
}
`;
}

function genComputeScanSort(v) {
  const wgSize = 64 << (v % 3);
  const sharedLen = wgSize * 2;
  const radixBits = 4 + (v % 2) * 4;
  const radixMask = (1 << radixBits) - 1;

  return `#version 450 core
#extension GL_KHR_shader_subgroup_basic : enable
#define WG_SIZE ${wgSize}
#define SHARED_LEN ${sharedLen}
#define RADIX_BITS ${radixBits}
#define RADIX_MASK ${radixMask}u

layout(local_size_x = WG_SIZE, local_size_y = 1, local_size_z = 1) in;

struct SortItem {
    uint key;
    uint payload;
};

layout(std140, binding = 0) uniform DispatchParams {
    uint itemCount;
    uint passShift;
    uint sortStage;
    uint sortSubstage;
    uint modeFlags;
    uint pad0;
    uint pad1;
    uint pad2;
} u_params;

layout(std430, binding = 1) coherent restrict buffer InputItems {
    SortItem items[];
} in_buf;

layout(std430, binding = 2) writeonly buffer OutputItems {
    SortItem items[];
} out_buf;

layout(std430, binding = 3) buffer BlockTotals {
    uint totals[];
} blk_buf;

shared uint s_scan[SHARED_LEN];
shared SortItem s_sort[SHARED_LEN];
shared uint s_hist[16];

uint extractRadixBucket(uint key, uint shift) {
    return (key >> shift) & RADIX_MASK;
}

uint hashMix32(uint x) {
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

void blellochUpSweep(uint tid, uint n) {
    uint offset = 1u;
    uint d = n >> 1u;
    while (d > 0u) {
        barrier();
        if (tid < d) {
            uint ai = offset * (2u * tid + 1u) - 1u;
            uint bi = offset * (2u * tid + 2u) - 1u;
            s_scan[bi] += s_scan[ai];
        }
        offset <<= 1u;
        d >>= 1u;
    }
}

void blellochDownSweep(uint tid, uint n, uint wgId) {
    if (tid == 0u) {
        blk_buf.totals[wgId] = s_scan[n - 1u];
        s_scan[n - 1u] = 0u;
    }
    uint d = 1u;
    uint offset = n;
    while (d < n) {
        offset >>= 1u;
        barrier();
        if (tid < d) {
            uint ai = offset * (2u * tid + 1u) - 1u;
            uint bi = offset * (2u * tid + 2u) - 1u;
            uint tmp = s_scan[ai];
            s_scan[ai] = s_scan[bi];
            s_scan[bi] += tmp;
        }
        d <<= 1u;
    }
    barrier();
}

void bitonicCompareSwap(uint i, uint j, bool ascending) {
    SortItem a = s_sort[i];
    SortItem b = s_sort[j];
    bool swapNeeded = ascending ? (a.key > b.key) : (a.key < b.key);
    if (swapNeeded) {
        s_sort[i] = b;
        s_sort[j] = a;
    }
}

void localBitonicSort(uint tid, uint n) {
    for (uint k = 2u; k <= n; k <<= 1u) {
        uint j = k >> 1u;
        while (j > 0u) {
            barrier();
            for (uint lane = tid; lane < n; lane += WG_SIZE) {
                uint ixj = lane ^ j;
                if (ixj > lane) {
                    bool asc = (lane & k) == 0u;
                    bitonicCompareSwap(lane, ixj, asc);
                }
            }
            j >>= 1u;
        }
    }
    barrier();
}

uint treeReduceMax(uint tid, uint n) {
    uint stride = n >> 1u;
    do {
        barrier();
        if (tid < stride) {
            uint a = s_scan[tid];
            uint b = s_scan[tid + stride];
            s_scan[tid] = a > b ? a : b;
        }
        stride >>= 1u;
    } while (stride > 0u);
    barrier();
    return s_scan[0];
}

void runPrefixScan(uint tid, uint wgId) {
    uint base = wgId * SHARED_LEN;
    uint idx0 = base + 2u * tid;
    uint idx1 = idx0 + 1u;
    s_scan[2u * tid] = idx0 < u_params.itemCount ? in_buf.items[idx0].key : 0u;
    s_scan[2u * tid + 1u] = idx1 < u_params.itemCount ? in_buf.items[idx1].key : 0u;

    blellochUpSweep(tid, SHARED_LEN);
    blellochDownSweep(tid, SHARED_LEN, wgId);

    if (idx0 < u_params.itemCount) {
        SortItem out0;
        out0.key = s_scan[2u * tid];
        out0.payload = in_buf.items[idx0].payload;
        out_buf.items[idx0] = out0;
    }
    if (idx1 < u_params.itemCount) {
        SortItem out1;
        out1.key = s_scan[2u * tid + 1u];
        out1.payload = in_buf.items[idx1].payload;
        out_buf.items[idx1] = out1;
    }
}

void runBitonicBlock(uint tid, uint wgId) {
    uint base = wgId * SHARED_LEN;
    for (uint i = tid; i < SHARED_LEN; i += WG_SIZE) {
        uint g = base + i;
        if (g < u_params.itemCount) {
            s_sort[i] = in_buf.items[g];
        } else {
            SortItem sent;
            sent.key = 0xFFFFFFFFu;
            sent.payload = 0u;
            s_sort[i] = sent;
        }
    }
    localBitonicSort(tid, SHARED_LEN);
    for (uint i = tid; i < SHARED_LEN; i += WG_SIZE) {
        uint g = base + i;
        if (g < u_params.itemCount) {
            out_buf.items[g] = s_sort[i];
        }
    }
}

void runRadixHistogram(uint tid, uint wgId) {
    if (tid < 16u) {
        s_hist[tid] = 0u;
    }
    barrier();
    uint base = wgId * SHARED_LEN;
    for (uint i = tid; i < SHARED_LEN; i += WG_SIZE) {
        uint g = base + i;
        if (g < u_params.itemCount) {
            uint bucket = extractRadixBucket(in_buf.items[g].key, u_params.passShift) & 15u;
            atomicAdd(s_hist[bucket], 1u);
        }
    }
    barrier();
    if (tid < 16u) {
        blk_buf.totals[wgId * 16u + tid] = s_hist[tid];
    }
}

void main() {
    uint tid = gl_LocalInvocationID.x;
    uint wgId = gl_WorkGroupID.x;
    uint mode = u_params.modeFlags & 3u;

    switch (mode) {
        case 0u:
            runPrefixScan(tid, wgId);
            break;
        case 1u:
            runBitonicBlock(tid, wgId);
            break;
        case 2u:
            runRadixHistogram(tid, wgId);
            break;
        default: {
            uint base = wgId * SHARED_LEN;
            for (uint i = tid; i < SHARED_LEN; i += WG_SIZE) {
                uint g = base + i;
                uint k = g < u_params.itemCount ? hashMix32(in_buf.items[g].key) : 0u;
                s_scan[i] = k;
            }
            uint mVal = treeReduceMax(tid, SHARED_LEN);
            if (tid == 0u) {
                blk_buf.totals[wgId] = mVal;
            }
            break;
        }
    }
    memoryBarrierShared();
}
`;
}

function genComputeFftParticles(v) {
  const wgX = 8 << (v % 2);
  const wgY = 8 << ((v + 1) % 2);
  const substeps = 2 + v;
  const dt = (0.016 / (1 + v)).toFixed(5);
  const damp = (0.985 - v * 0.005).toFixed(4);

  return `#version 450 core
#define TWO_PI 6.2831853
#define SUBSTEPS ${substeps}
#define DT_FIXED ${dt}
#define DAMPING ${damp}
#define SOFTENING 0.0025

layout(local_size_x = ${wgX}, local_size_y = ${wgY}, local_size_z = 1) in;

struct Complex {
    float re;
    float im;
};

struct Particle {
    vec4 posMass;
    vec4 velLife;
    vec4 colorSize;
    uvec4 meta;
};

struct Attractor {
    vec4 posStrength;
    vec4 axisFalloff;
};

layout(std140, binding = 0) uniform SimConfig {
    vec4 boundsMin;
    vec4 boundsMax;
    vec4 gravityDt;
    Attractor attractors[4];
    uint particleCount;
    uint fftSize;
    uint fftStage;
    uint frameIndex;
} u_sim;

layout(std430, binding = 1) coherent restrict buffer ParticleBuf {
    Particle items[];
} pbuf;

layout(std430, binding = 2) buffer SpectrumBuf {
    Complex bins[];
} sbuf;

layout(rgba16f, binding = 3) writeonly uniform image2D u_outField;
layout(binding = 4, offset = 0) uniform atomic_uint u_aliveCounter;

shared vec4 s_tilePos[64];
shared Complex s_fftTile[64];

Complex cAdd(Complex a, Complex b) {
    Complex r;
    r.re = a.re + b.re;
    r.im = a.im + b.im;
    return r;
}

Complex cSub(Complex a, Complex b) {
    Complex r;
    r.re = a.re - b.re;
    r.im = a.im - b.im;
    return r;
}

Complex cMul(Complex a, Complex b) {
    Complex r;
    r.re = a.re * b.re - a.im * b.im;
    r.im = a.re * b.im + a.im * b.re;
    return r;
}

Complex twiddleFactor(uint k, uint n, float signDir) {
    double angle = double(signDir) * 6.283185307179586lf * double(k) / double(max(n, 1u));
    Complex w;
    w.re = float(cos(float(angle)));
    w.im = float(sin(float(angle)));
    return w;
}

uint hashU32(uint state) {
    state ^= 2747636419u;
    state *= 2654435769u;
    state ^= state >> 16u;
    state *= 2654435769u;
    state ^= state >> 16u;
    return state;
}

vec3 computeAttractorForce(vec3 pos, vec3 vel) {
    vec3 force = vec3(0.0);
    for (int i = 0; i < 4; ++i) {
        vec3 delta = u_sim.attractors[i].posStrength.xyz - pos;
        float distSq = dot(delta, delta) + SOFTENING;
        float invDist = inversesqrt(distSq);
        float strength = u_sim.attractors[i].posStrength.w;
        float falloff = u_sim.attractors[i].axisFalloff.w;
        vec3 radial = delta * (invDist * strength / (1.0 + distSq * falloff));
        vec3 swirl = cross(u_sim.attractors[i].axisFalloff.xyz, delta) * (invDist * 0.25);
        force += radial + swirl - vel * 0.02;
    }
    return force;
}

vec3 computeNBodyTileForce(vec3 pos, uint tileCount) {
    vec3 acc = vec3(0.0);
    for (uint j = 0u; j < tileCount; ++j) {
        vec4 other = s_tilePos[j];
        vec3 diff = other.xyz - pos;
        float d2 = dot(diff, diff) + SOFTENING;
        float invD = inversesqrt(d2);
        float invD3 = invD * invD * invD;
        acc += diff * (other.w * invD3);
    }
    return acc;
}

void collideBounds(inout vec3 pos, inout vec3 vel, float restitution) {
    vec3 bmin = u_sim.boundsMin.xyz;
    vec3 bmax = u_sim.boundsMax.xyz;
    if (pos.x < bmin.x) {
        pos.x = bmin.x;
        vel.x = abs(vel.x) * restitution;
    } else if (pos.x > bmax.x) {
        pos.x = bmax.x;
        vel.x = -abs(vel.x) * restitution;
    }
    if (pos.y < bmin.y) {
        pos.y = bmin.y;
        vel.y = abs(vel.y) * restitution;
    } else if (pos.y > bmax.y) {
        pos.y = bmax.y;
        vel.y = -abs(vel.y) * restitution;
    }
    if (pos.z < bmin.z) {
        pos.z = bmin.z;
        vel.z = abs(vel.z) * restitution;
    } else if (pos.z > bmax.z) {
        pos.z = bmax.z;
        vel.z = -abs(vel.z) * restitution;
    }
}

void butterflyStep(uint localIdx, uint stage) {
    uint halfSpan = 1u << stage;
    uint span = halfSpan << 1u;
    uint group = localIdx / halfSpan;
    uint offset = localIdx % halfSpan;
    uint i0 = group * span + offset;
    uint i1 = i0 + halfSpan;
    if (i1 < 64u) {
        Complex a = s_fftTile[i0];
        Complex b = s_fftTile[i1];
        Complex w = twiddleFactor(offset, span, -1.0);
        Complex wb = cMul(w, b);
        s_fftTile[i0] = cAdd(a, wb);
        s_fftTile[i1] = cSub(a, wb);
    }
}

void main() {
    uvec2 gid = gl_GlobalInvocationID.xy;
    uint localFlat = gl_LocalInvocationID.y * uint(${wgX}) + gl_LocalInvocationID.x;
    uint idx = gid.y * u_sim.fftSize + gid.x;

    if (localFlat < 64u) {
        uint srcIdx = (idx + localFlat) % max(u_sim.particleCount, 1u);
        s_tilePos[localFlat] = pbuf.items[srcIdx].posMass;
        uint specIdx = (idx + localFlat) % max(u_sim.fftSize, 1u);
        s_fftTile[localFlat] = sbuf.bins[specIdx];
    }
    barrier();

    if (localFlat < 32u) {
        uint st = u_sim.fftStage & 5u;
        butterflyStep(localFlat, st);
    }
    barrier();

    if (idx < u_sim.particleCount) {
        Particle pt = pbuf.items[idx];
        vec3 pos = pt.posMass.xyz;
        float mass = max(pt.posMass.w, 0.01);
        vec3 vel = pt.velLife.xyz;
        float life = pt.velLife.w;

        float dt = (u_sim.gravityDt.w > 0.0 ? u_sim.gravityDt.w : DT_FIXED) / float(SUBSTEPS);
        int step = 0;
        while (step < SUBSTEPS) {
            vec3 fAttr = computeAttractorForce(pos, vel);
            vec3 fNbody = computeNBodyTileForce(pos, 64u);
            vec3 accel = u_sim.gravityDt.xyz + (fAttr + fNbody) / mass;
            vel = (vel + accel * dt) * DAMPING;
            pos += vel * dt;
            collideBounds(pos, vel, 0.72);
            step++;
        }

        life -= dt * float(SUBSTEPS);
        if (life <= 0.0) {
            uint h = hashU32(idx ^ (u_sim.frameIndex * 1664525u + 1013904223u));
            vec3 rnd = vec3(float(h & 255u), float((h >> 8u) & 255u), float((h >> 16u) & 255u)) * (1.0 / 255.0);
            pos = mix(u_sim.boundsMin.xyz, u_sim.boundsMax.xyz, rnd);
            vel = (rnd - 0.5) * 2.0;
            life = 2.0 + rnd.x * 4.0;
        } else {
            uint aliveSlot = atomicCounterIncrement(u_aliveCounter);
            pt.meta.w = aliveSlot;
        }

        pt.posMass = vec4(pos, mass);
        pt.velLife = vec4(vel, life);
        float speed = length(vel);
        pt.colorSize.rgb = mix(vec3(0.15, 0.45, 0.95), vec3(1.0, 0.42, 0.12), clamp(speed * 0.25, 0.0, 1.0));
        pbuf.items[idx] = pt;

        Complex bin = s_fftTile[localFlat & 63u];
        float mag = sqrt(bin.re * bin.re + bin.im * bin.im);
        imageStore(u_outField, ivec2(gid), vec4(pt.colorSize.rgb, mag));
    }
}
`;
}

// ---------------------------------------------------------------------------
// Independent JS GLSL 4.50 / `glsl 7.0.0` Parser & FNV-1a 64-bit Oracle
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const buf = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, buf.length), buf);
}

function foldOptStr(h, s) {
  return s !== null ? foldStr(mix(h, 1), s) : mix(h, 0);
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
function f32Bits(x) {
  f32View.setFloat32(0, Math.fround(x), true);
  return f32View.getUint32(0, true);
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);
function f64Bits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}

const BUILTIN_TAGS = new Map([
  ['void', 1], ['bool', 2], ['int', 3], ['uint', 4], ['float', 5], ['double', 6],
  ['vec2', 7], ['vec3', 8], ['vec4', 9],
  ['dvec2', 10], ['dvec3', 11], ['dvec4', 12],
  ['bvec2', 13], ['bvec3', 14], ['bvec4', 15],
  ['ivec2', 16], ['ivec3', 17], ['ivec4', 18],
  ['uvec2', 19], ['uvec3', 20], ['uvec4', 21],
  ['mat2', 22], ['mat2x2', 22], ['mat3', 23], ['mat3x3', 23], ['mat4', 24], ['mat4x4', 24],
  ['mat2x3', 25], ['mat2x4', 26], ['mat3x2', 27], ['mat3x4', 28], ['mat4x2', 29], ['mat4x3', 30],
  ['dmat2', 31], ['dmat2x2', 31], ['dmat3', 32], ['dmat3x3', 32], ['dmat4', 33], ['dmat4x4', 33],
  ['dmat2x3', 34], ['dmat2x4', 35], ['dmat3x2', 36], ['dmat3x4', 37], ['dmat4x2', 38], ['dmat4x3', 39],
  ['sampler1D', 40], ['image1D', 41], ['sampler2D', 42], ['image2D', 43],
  ['sampler3D', 44], ['image3D', 45], ['samplerCube', 46], ['imageCube', 47],
  ['sampler2DRect', 48], ['image2DRect', 49], ['sampler1DArray', 50], ['image1DArray', 51],
  ['sampler2DArray', 52], ['image2DArray', 53], ['samplerBuffer', 54], ['imageBuffer', 55],
  ['sampler2DMS', 56], ['image2DMS', 57], ['sampler2DMSArray', 58], ['image2DMSArray', 59],
  ['samplerCubeArray', 60], ['imageCubeArray', 61],
  ['sampler1DShadow', 62], ['sampler2DShadow', 63], ['sampler2DRectShadow', 64],
  ['sampler1DArrayShadow', 65], ['sampler2DArrayShadow', 66], ['samplerCubeShadow', 67],
  ['samplerCubeArrayShadow', 68],
  ['isampler1D', 69], ['iimage1D', 70], ['isampler2D', 71], ['iimage2D', 72],
  ['isampler3D', 73], ['iimage3D', 74], ['isamplerCube', 75], ['iimageCube', 76],
  ['isampler2DRect', 77], ['iimage2DRect', 78], ['isampler1DArray', 79], ['iimage1DArray', 80],
  ['isampler2DArray', 81], ['iimage2DArray', 82], ['isamplerBuffer', 83], ['iimageBuffer', 84],
  ['isampler2DMS', 85], ['iimage2DMS', 86], ['isampler2DMSArray', 87], ['iimage2DMSArray', 88],
  ['isamplerCubeArray', 89], ['iimageCubeArray', 90],
  ['atomic_uint', 91],
  ['usampler1D', 92], ['uimage1D', 93], ['usampler2D', 94], ['uimage2D', 95],
  ['usampler3D', 96], ['uimage3D', 97], ['usamplerCube', 98], ['uimageCube', 99],
  ['usampler2DRect', 100], ['uimage2DRect', 101], ['usampler1DArray', 102], ['uimage1DArray', 103],
  ['usampler2DArray', 104], ['uimage2DArray', 105], ['usamplerBuffer', 106], ['uimageBuffer', 107],
  ['usampler2DMS', 108], ['uimage2DMS', 109], ['usampler2DMSArray', 110], ['uimage2DMSArray', 111],
  ['usamplerCubeArray', 112], ['uimageCubeArray', 113],
]);

const STORAGE_TAGS = new Map([
  ['const', 1], ['inout', 2], ['in', 3], ['out', 4], ['centroid', 5], ['patch', 6],
  ['sample', 7], ['uniform', 8], ['attribute', 9], ['varying', 10], ['buffer', 11],
  ['shared', 12], ['coherent', 13], ['volatile', 14], ['restrict', 15], ['readonly', 16],
  ['writeonly', 17],
]);
const PREC_TAGS = new Map([['highp', 1], ['mediump', 2], ['lowp', 3]]);
const INTERP_TAGS = new Map([['smooth', 1], ['flat', 2], ['noperspective', 3]]);
const QUAL_SET = new Set([
  ...STORAGE_TAGS.keys(), ...PREC_TAGS.keys(), ...INTERP_TAGS.keys(),
  'subroutine', 'layout', 'invariant', 'precise',
]);

const BIN_OPS = new Map([
  ['||', [1, 10]], ['^^', [2, 20]], ['&&', [3, 30]],
  ['|', [4, 40]], ['^', [5, 50]], ['&', [6, 60]],
  ['==', [7, 70]], ['!=', [8, 70]],
  ['<', [9, 80]], ['>', [10, 80]], ['<=', [11, 80]], ['>=', [12, 80]],
  ['<<', [13, 90]], ['>>', [14, 90]],
  ['+', [15, 100]], ['-', [16, 100]],
  ['*', [17, 110]], ['/', [18, 110]], ['%', [19, 110]],
]);

const ASSIGN_OPS = new Map([
  ['=', 1], ['*=', 2], ['/=', 3], ['%=', 4], ['+=', 5], ['-=', 6],
  ['<<=', 7], ['>>=', 8], ['&=', 9], ['^=', 10], ['|=', 11],
]);

const UNARY_OPS = new Map([['++', 1], ['--', 2], ['+', 3], ['-', 4], ['!', 5], ['~', 6]]);

function lexJs(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    // skip ws & comments
    while (i < n) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        i += 2;
        while (i < n && src[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        i += 2;
        const end = src.indexOf('*/', i);
        if (end < 0) throw new Error('unterminated comment');
        i = end + 2;
        continue;
      }
      break;
    }
    if (i >= n) break;
    const c = src[i];
    if (c === '#') {
      const start = i;
      while (i < n && src[i] !== '\n') i++;
      toks.push({ k: 'pp', v: src.slice(start, i) });
      continue;
    }
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_') {
      const start = i++;
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
      toks.push({ k: 'id', v: src.slice(start, i) });
      continue;
    }
    if ((c >= '0' && c <= '9') || (c === '.' && i + 1 < n && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i;
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        i += 2;
        while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
        const isU = src[i] === 'u' || src[i] === 'U';
        if (isU) i++;
        toks.push({ k: isU ? 'uint' : 'int', v: src.slice(start, i) });
        continue;
      }
      let isFloat = false;
      if (c === '.') { isFloat = true; i++; while (i < n && /[0-9]/.test(src[i])) i++; }
      else {
        while (i < n && /[0-9]/.test(src[i])) i++;
        if (src[i] === '.') { isFloat = true; i++; while (i < n && /[0-9]/.test(src[i])) i++; }
      }
      if (src[i] === 'e' || src[i] === 'E') {
        // Check glsl 7.0.0 quirk: no 0e5
        if (!src.slice(start, i).includes('.') && src[start] === '0') {
          throw new Error(`glsl 7.0.0 forbids 0e exponent: ${src.slice(start, i + 3)}`);
        }
        isFloat = true;
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        while (i < n && /[0-9]/.test(src[i])) i++;
      }
      if (isFloat) {
        if (src.slice(i, i + 2) === 'lf' || src.slice(i, i + 2) === 'LF') {
          i += 2;
          toks.push({ k: 'double', v: src.slice(start, i) });
        } else {
          if (src[i] === 'f' || src[i] === 'F') i++;
          toks.push({ k: 'float', v: src.slice(start, i) });
        }
      } else {
        const isU = src[i] === 'u' || src[i] === 'U';
        if (isU) i++;
        toks.push({ k: isU ? 'uint' : 'int', v: src.slice(start, i) });
      }
      continue;
    }
    const s3 = src.slice(i, i + 3);
    if (s3 === '<<=' || s3 === '>>=') { toks.push({ k: 'op', v: s3 }); i += 3; continue; }
    const s2 = src.slice(i, i + 2);
    if (['==','!=','<=','>=','&&','||','^^','++','--','<<','>>','+=','-=','*=','/=','%=','&=','^=','|='].includes(s2)) {
      toks.push({ k: 'op', v: s2 }); i += 2; continue;
    }
    toks.push({ k: 'op', v: c }); i++;
  }
  toks.push({ k: 'eof', v: '' });
  return toks;
}

// Independent recursive-descent + Pratt JS oracle mirroring `glsl 7.0.0` AST & `kernel.rs` fold
function parseAndFoldJs(hIn, src) {
  const toks = lexJs(src);
  let pos = 0;
  const peek = (off = 0) => toks[Math.min(pos + off, toks.length - 1)];
  const next = () => toks[pos++];
  const eat = (k, v) => {
    const t = peek();
    if (t.k === k && (v === undefined || t.v === v)) { pos++; return true; }
    return false;
  };
  const expect = (k, v) => {
    const t = next();
    if (t.k !== k || (v !== undefined && t.v !== v)) {
      throw new Error(`expected ${k} ${v ?? ''} got ${t.k} '${t.v}' at tok ${pos - 1}`);
    }
    return t;
  };

  function parseArraySpec() {
    const dims = [];
    while (eat('op', '[')) {
      if (eat('op', ']')) {
        dims.push({ k: 'unsized' });
      } else {
        const e = parseCond();
        expect('op', ']');
        dims.push({ k: 'sized', e });
      }
    }
    return dims;
  }

  function parseOptArraySpec() {
    return peek().k === 'op' && peek().v === '[' ? parseArraySpec() : null;
  }

  function parseArrayedIdent() {
    const id = expect('id').v;
    return { id, arr: parseOptArraySpec() };
  }

  function parseOptQual() {
    if (!(peek().k === 'id' && QUAL_SET.has(peek().v))) return null;
    const qs = [];
    while (peek().k === 'id' && QUAL_SET.has(peek().v)) {
      const w = next().v;
      if (w === 'layout') {
        expect('op', '(');
        const ids = [];
        do {
          const nw = expect('id').v;
          if (nw === 'shared') ids.push({ k: 'shared' });
          else {
            const expr = eat('op', '=') ? parseCond() : null;
            ids.push({ k: 'id', name: nw, expr });
          }
        } while (eat('op', ','));
        expect('op', ')');
        qs.push({ k: 'layout', ids });
      } else if (w === 'subroutine') {
        const tns = [];
        if (eat('op', '(')) {
          if (!(peek().k === 'op' && peek().v === ')')) {
            do { tns.push(expect('id').v); } while (eat('op', ','));
          }
          expect('op', ')');
        }
        qs.push({ k: 'storage', tag: 18, types: tns });
      } else if (STORAGE_TAGS.has(w)) {
        qs.push({ k: 'storage', tag: STORAGE_TAGS.get(w) });
      } else if (PREC_TAGS.has(w)) {
        qs.push({ k: 'prec', tag: PREC_TAGS.get(w) });
      } else if (INTERP_TAGS.has(w)) {
        qs.push({ k: 'interp', tag: INTERP_TAGS.get(w) });
      } else if (w === 'invariant') {
        qs.push({ k: 'invariant' });
      } else if (w === 'precise') {
        qs.push({ k: 'precise' });
      }
    }
    return qs;
  }

  function parseStructField() {
    const qual = parseOptQual();
    const ty = parseTypeSpec();
    const idents = [];
    do { idents.push(parseArrayedIdent()); } while (eat('op', ','));
    expect('op', ';');
    return { qual, ty, idents };
  }

  function parseTypeSpec() {
    const t = expect('id').v;
    let nonArr;
    if (t === 'struct') {
      const name = peek().k === 'id' ? next().v : null;
      expect('op', '{');
      const fields = [];
      while (!(peek().k === 'op' && peek().v === '}')) fields.push(parseStructField());
      expect('op', '}');
      if (fields.length === 0) throw new Error('empty struct');
      nonArr = { k: 'struct', name, fields };
    } else if (BUILTIN_TAGS.has(t)) {
      nonArr = { k: 'builtin', tag: BUILTIN_TAGS.get(t) };
    } else {
      nonArr = { k: 'typename', name: t };
    }
    return { ty: nonArr, arr: parseOptArraySpec() };
  }

  function parseFst() {
    return { qual: parseOptQual(), ty: parseTypeSpec() };
  }

  function parseInit() {
    if (eat('op', '{')) {
      const list = [];
      while (!(peek().k === 'op' && peek().v === '}')) {
        list.push(parseInit());
        if (!eat('op', ',')) break;
      }
      expect('op', '}');
      return { k: 'list', list };
    }
    return { k: 'simple', e: parseAssign() };
  }

  function parseCallArgs() {
    expect('op', '(');
    if (eat('op', ')')) return [];
    if (peek().k === 'id' && peek().v === 'void' && peek(1).k === 'op' && peek(1).v === ')') {
      next(); next(); return [];
    }
    const args = [];
    do { args.push(parseAssign()); } while (eat('op', ','));
    expect('op', ')');
    return args;
  }

  function parsePrimary() {
    const t = peek();
    if (t.k === 'op' && t.v === '(') {
      next();
      const e = parseExpr();
      expect('op', ')');
      return e;
    }
    if (t.k === 'float') { next(); return { k: 'float', v: parseFloat(t.v.replace(/[fF]$/, '')) }; }
    if (t.k === 'double') { next(); return { k: 'double', v: parseFloat(t.v.replace(/(lf|LF)$/, '')) }; }
    if (t.k === 'uint') {
      next();
      const raw = t.v.replace(/[uU]$/, '');
      const val = raw.startsWith('0x') || raw.startsWith('0X') ? parseInt(raw.slice(2), 16)
        : raw.length > 1 && raw[0] === '0' ? parseInt(raw, 8) : parseInt(raw, 10);
      return { k: 'uint', v: val >>> 0 };
    }
    if (t.k === 'int') {
      next();
      const raw = t.v;
      const val = raw.startsWith('0x') || raw.startsWith('0X') ? parseInt(raw.slice(2), 16)
        : raw.length > 1 && raw[0] === '0' ? parseInt(raw, 8) : parseInt(raw, 10);
      return { k: 'int', v: val >>> 0 };
    }
    if (t.k === 'id' && (t.v === 'true' || t.v === 'false')) {
      next(); return { k: 'bool', v: t.v === 'true' };
    }
    if (t.k === 'id') {
      next();
      if (peek().k === 'op' && peek().v === '(') {
        return { k: 'call', fun: { k: 'id', name: t.v }, args: parseCallArgs() };
      }
      return { k: 'var', name: t.v };
    }
    throw new Error(`unexpected primary ${t.k} '${t.v}'`);
  }

  function parsePostfix() {
    let e = parsePrimary();
    while (true) {
      if (peek().k === 'op' && peek().v === '[') {
        e = { k: 'bracket', e, arr: parseArraySpec() };
      } else if (eat('op', '.')) {
        e = { k: 'dot', e, field: expect('id').v };
      } else if (peek().k === 'op' && peek().v === '(') {
        e = { k: 'call', fun: { k: 'expr', e }, args: parseCallArgs() };
      } else if (eat('op', '++')) {
        e = { k: 'postinc', e };
      } else if (eat('op', '--')) {
        e = { k: 'postdec', e };
      } else break;
    }
    return e;
  }

  function parseUnary() {
    if (peek().k === 'op' && UNARY_OPS.has(peek().v)) {
      const op = UNARY_OPS.get(next().v);
      return { k: 'unary', op, e: parseUnary() };
    }
    return parsePostfix();
  }

  function parseBinary(minBp) {
    let lhs = parseUnary();
    while (peek().k === 'op' && BIN_OPS.has(peek().v)) {
      const [tag, bp] = BIN_OPS.get(peek().v);
      if (bp < minBp) break;
      const opStr = next().v;
      const rhs = parseBinary(bp + 1);
      // Enforce strict glsl 7.0.0 parity: forbid unparenthesized 3-way &, ^, |
      if ((opStr === '&' || opStr === '^' || opStr === '|') && lhs.k === 'binary' && lhs.op === tag) {
        throw new Error(`unparenthesized 3-way bitwise ${opStr} diverges in glsl 7.0.0`);
      }
      lhs = { k: 'binary', op: tag, lhs, rhs };
    }
    return lhs;
  }

  function parseCond() {
    let e = parseBinary(1);
    while (eat('op', '?')) {
      const t = parseExpr();
      expect('op', ':');
      const el = parseAssign();
      e = { k: 'ternary', c: e, t, el };
    }
    return e;
  }

  function parseAssign() {
    const lhs = parseCond();
    if (peek().k === 'op' && ASSIGN_OPS.has(peek().v)) {
      const op = ASSIGN_OPS.get(next().v);
      const rhs = parseAssign();
      return { k: 'assign', lhs, op, rhs };
    }
    return lhs;
  }

  function parseExpr() {
    const first = parseAssign();
    if (eat('op', ',')) {
      return { k: 'comma', l: first, r: parseExpr() };
    }
    return first;
  }

  function peekAfterArr(startIdx) {
    let j = startIdx;
    while (toks[j] && toks[j].k === 'op' && toks[j].v === '[') {
      let d = 1; j++;
      while (d > 0 && toks[j]) {
        if (toks[j].k === 'op' && toks[j].v === '[') d++;
        else if (toks[j].k === 'op' && toks[j].v === ']') d--;
        j++;
      }
    }
    return toks[j] ?? { k: 'eof', v: '' };
  }

  function looksLikeDecl() {
    const t = peek();
    if (t.k !== 'id') return false;
    if (t.v === 'precision' || t.v === 'struct' || QUAL_SET.has(t.v)) return true;
    const after = peekAfterArr(pos + 1);
    if (BUILTIN_TAGS.has(t.v)) return after.k === 'id' || (after.k === 'op' && after.v === ';');
    return after.k === 'id';
  }

  function parseFuncProtoAfterName(fst, name) {
    expect('op', '(');
    const params = [];
    if (!(peek().k === 'op' && peek().v === ')')) {
      do {
        const qual = parseOptQual();
        const ty = parseTypeSpec();
        if (peek().k === 'id') {
          params.push({ k: 'named', qual, ty, ident: parseArrayedIdent() });
        } else {
          params.push({ k: 'unnamed', qual, ty });
        }
      } while (eat('op', ','));
    }
    expect('op', ')');
    return { ty: fst, name, params };
  }

  function parseDecl(allowFuncDef) {
    if (eat('id', 'precision')) {
      const pq = PREC_TAGS.get(expect('id').v);
      const ty = parseTypeSpec();
      expect('op', ';');
      return { ext: 'decl', d: { k: 'prec', pq, ty } };
    }
    const qual = parseOptQual();
    if (qual !== null) {
      if (peek().k === 'op' && (peek().v === ';' || peek().v === ',')) {
        const idents = [];
        while (eat('op', ',')) idents.push(expect('id').v);
        expect('op', ';');
        return { ext: 'decl', d: { k: 'global', qual, idents } };
      }
      if (peek().k === 'id' && peek(1).k === 'op' && peek(1).v === '{') {
        const name = next().v;
        expect('op', '{');
        const fields = [];
        while (!(peek().k === 'op' && peek().v === '}')) fields.push(parseStructField());
        expect('op', '}');
        const ident = peek().k === 'id' ? parseArrayedIdent() : null;
        expect('op', ';');
        return { ext: 'decl', d: { k: 'block', qual, name, fields, ident } };
      }
    }
    const ty = parseTypeSpec();
    const fst = { qual, ty };
    if (peek().k === 'id' && peek(1).k === 'op' && peek(1).v === '(') {
      const name = next().v;
      const proto = parseFuncProtoAfterName(fst, name);
      if (allowFuncDef && peek().k === 'op' && peek().v === '{') {
        const body = parseCompoundBody();
        return { ext: 'funcdef', proto, body };
      }
      expect('op', ';');
      return { ext: 'decl', d: { k: 'proto', proto } };
    }
    let name = null, arr = null, init = null;
    if (peek().k === 'id') {
      name = next().v;
      arr = parseOptArraySpec();
      if (eat('op', '=')) init = parseInit();
    }
    const tail = [];
    while (eat('op', ',')) {
      const ident = parseArrayedIdent();
      const tinit = eat('op', '=') ? parseInit() : null;
      tail.push({ ident, init: tinit });
    }
    expect('op', ';');
    return { ext: 'decl', d: { k: 'idl', head: { ty: fst, name, arr, init }, tail } };
  }

  function parseCompoundBody() {
    expect('op', '{');
    const stmts = [];
    while (!(peek().k === 'op' && peek().v === '}')) stmts.push(parseStmt());
    expect('op', '}');
    return stmts;
  }

  function parseStmt() {
    const t = peek();
    if (t.k === 'pp') throw new Error(`glsl 7.0.0 forbids # directive inside function: ${t.v}`);
    if (t.k === 'op' && t.v === '{') return { k: 'compound', stmts: parseCompoundBody() };
    if (eat('op', ';')) return { k: 'expr', e: null };
    if (t.k === 'id') {
      if (t.v === 'continue') { next(); expect('op', ';'); return { k: 'jump', j: 1 }; }
      if (t.v === 'break') { next(); expect('op', ';'); return { k: 'jump', j: 2 }; }
      if (t.v === 'discard') { next(); expect('op', ';'); return { k: 'jump', j: 4 }; }
      if (t.v === 'return') {
        next();
        const e = !(peek().k === 'op' && peek().v === ';') ? parseExpr() : null;
        expect('op', ';');
        return { k: 'jump', j: 3, e };
      }
      if (t.v === 'if') {
        next(); expect('op', '('); const cond = parseExpr(); expect('op', ')');
        const thenS = parseStmt();
        const elseS = eat('id', 'else') ? parseStmt() : null;
        return { k: 'if', cond, thenS, elseS };
      }
      if (t.v === 'switch') {
        next(); expect('op', '('); const head = parseExpr(); expect('op', ')');
        expect('op', '{');
        const body = [];
        while (!(peek().k === 'op' && peek().v === '}')) body.push(parseStmt());
        expect('op', '}');
        return { k: 'switch', head, body };
      }
      if (t.v === 'case') { next(); const e = parseExpr(); expect('op', ':'); return { k: 'case', e }; }
      if (t.v === 'default') { next(); expect('op', ':'); return { k: 'default' }; }
      if (t.v === 'while') {
        next(); expect('op', '('); const cond = { k: 'expr', e: parseExpr() }; expect('op', ')');
        return { k: 'while', cond, body: parseStmt() };
      }
      if (t.v === 'do') {
        next(); const body = parseStmt(); expect('id', 'while'); expect('op', '(');
        const cond = parseExpr(); expect('op', ')'); expect('op', ';');
        return { k: 'dowhile', body, cond };
      }
      if (t.v === 'for') {
        next(); expect('op', '(');
        let init;
        if (eat('op', ';')) init = { k: 'expr', e: null };
        else if (looksLikeDecl()) init = { k: 'decl', d: parseDecl(false).d };
        else { const e = parseExpr(); expect('op', ';'); init = { k: 'expr', e }; }
        const cond = !(peek().k === 'op' && peek().v === ';') ? { k: 'expr', e: parseExpr() } : null;
        expect('op', ';');
        const post = !(peek().k === 'op' && peek().v === ')') ? parseExpr() : null;
        expect('op', ')');
        return { k: 'for', init, cond, post, body: parseStmt() };
      }
      if (looksLikeDecl()) return { k: 'decl', d: parseDecl(false).d };
    }
    const e = parseExpr();
    expect('op', ';');
    return { k: 'expr', e };
  }

  function parsePp(raw) {
    const rest = raw.slice(1).trimStart();
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(rest);
    if (!m) throw new Error(`bad pp: ${raw}`);
    const kw = m[1];
    const body = m[2].replace(/^[ \t]+/, '');
    if (kw === 'version') {
      const parts = body.trim().split(/[ \t]+/);
      const profMap = { core: 1, compatibility: 2, es: 3 };
      return { k: 'version', version: parseInt(parts[0], 10), profile: parts[1] ? profMap[parts[1]] : 0 };
    }
    if (kw === 'extension') {
      const em = /^([A-Za-z_][A-Za-z0-9_]*)(?:[ \t]*:[ \t]*([A-Za-z_][A-Za-z0-9_]*))?$/.exec(body.trim());
      const behMap = { require: 1, enable: 2, warn: 3, disable: 4 };
      return { k: 'extension', name: em[1], beh: em[2] ? behMap[em[2]] : 0 };
    }
    if (kw === 'define') {
      const dm = /^([A-Za-z_][A-Za-z0-9_]*)(.*)$/.exec(body);
      const ident = dm[1];
      const after = dm[2];
      if (after.startsWith('(')) {
        const close = after.indexOf(')');
        const argsStr = after.slice(1, close).trim();
        const args = argsStr ? argsStr.split(',').map((s) => s.trim()) : [];
        const value = after.slice(close + 1).replace(/^[ \t]+/, '');
        return { k: 'define_fn', ident, args, value };
      }
      return { k: 'define_obj', ident, value: after.replace(/^[ \t]+/, '') };
    }
    if (kw === 'ifdef') return { k: 'ifdef', ident: body.trim() };
    if (kw === 'ifndef') return { k: 'ifndef', ident: body.trim() };
    if (kw === 'elif') return { k: 'elif', cond: body };
    if (kw === 'if') return { k: 'if', cond: body };
    if (kw === 'else') return { k: 'else' };
    if (kw === 'endif') return { k: 'endif' };
    if (kw === 'undef') return { k: 'undef', name: body.trim() };
    if (kw === 'pragma') return { k: 'pragma', cmd: body };
    if (kw === 'error') return { k: 'error', msg: body };
    throw new Error(`unsupported pp in oracle: ${raw}`);
  }

  const exts = [];
  while (peek().k !== 'eof') {
    if (peek().k === 'pp') {
      exts.push({ ext: 'pp', pp: parsePp(next().v) });
    } else {
      exts.push(parseDecl(true));
    }
  }
  // Enforce glsl 7.0.0 quirk: Declaration::Global cannot be the very last ext decl
  if (exts.length > 0 && exts[exts.length - 1].ext === 'decl' && exts[exts.length - 1].d.k === 'global') {
    throw new Error('glsl 7.0.0 requires a declaration after layout(...) in;');
  }

  // Recursive FNV-1a 64-bit folder matching `kernel.blood` and `kernel.rs` bit-for-bit
  function fArray(h, arr) {
    h = mix(h, arr.length);
    for (const d of arr) {
      if (d.k === 'unsized') h = mix(h, 1);
      else h = fExpr(mix(h, 2), d.e);
    }
    return h;
  }
  function fOptArray(h, arr) { return arr ? fArray(mix(h, 1), arr) : mix(h, 0); }
  function fQual(h, qs) {
    h = mix(h, qs.length);
    for (const q of qs) {
      if (q.k === 'storage') {
        h = mix(mix(h, 1), q.tag);
        if (q.tag === 18) {
          h = mix(h, q.types.length);
          for (const t of q.types) h = foldStr(h, t);
        }
      } else if (q.k === 'layout') {
        h = mix(mix(h, 2), q.ids.length);
        for (const lid of q.ids) {
          if (lid.k === 'id') h = fOptExpr(foldStr(mix(h, 1), lid.name), lid.expr);
          else h = mix(h, 2);
        }
      } else if (q.k === 'prec') h = mix(mix(h, 3), q.tag);
      else if (q.k === 'interp') h = mix(mix(h, 4), q.tag);
      else if (q.k === 'invariant') h = mix(h, 5);
      else if (q.k === 'precise') h = mix(h, 6);
    }
    return h;
  }
  function fOptQual(h, qs) { return qs ? fQual(mix(h, 1), qs) : mix(h, 0); }
  function fArrId(h, ai) { return fOptArray(foldStr(h, ai.id), ai.arr); }
  function fField(h, f) {
    h = fType(fOptQual(h, f.qual), f.ty);
    h = mix(h, f.idents.length);
    for (const ai of f.idents) h = fArrId(h, ai);
    return h;
  }
  function fType(h, ts) {
    if (ts.ty.k === 'builtin') h = mix(mix(h, 1), ts.ty.tag);
    else if (ts.ty.k === 'struct') {
      h = foldOptStr(mix(h, 2), ts.ty.name);
      h = mix(h, ts.ty.fields.length);
      for (const f of ts.ty.fields) h = fField(h, f);
    } else h = foldStr(mix(h, 3), ts.ty.name);
    return fOptArray(h, ts.arr);
  }
  function fFst(h, fst) { return fType(fOptQual(h, fst.qual), fst.ty); }
  function fOptExpr(h, e) { return e ? fExpr(mix(h, 1), e) : mix(h, 0); }
  function fExpr(h, e) {
    switch (e.k) {
      case 'var': return foldStr(mix(h, 1), e.name);
      case 'int': return mix(mix(h, 2), e.v);
      case 'uint': return mix(mix(h, 3), e.v);
      case 'bool': return mix(mix(h, 4), e.v ? 1 : 0);
      case 'float': return mix(mix(h, 5), f32Bits(e.v));
      case 'double': return mix(mix(h, 6), f64Bits(e.v));
      case 'unary': return fExpr(mix(mix(h, 7), e.op), e.e);
      case 'binary': return fExpr(fExpr(mix(mix(h, 8), e.op), e.lhs), e.rhs);
      case 'ternary': return fExpr(fExpr(fExpr(mix(h, 9), e.c), e.t), e.el);
      case 'assign': return fExpr(mix(fExpr(mix(h, 10), e.lhs), e.op), e.rhs);
      case 'bracket': return fArray(fExpr(mix(h, 11), e.e), e.arr);
      case 'call':
        h = e.fun.k === 'id' ? foldStr(mix(mix(h, 12), 1), e.fun.name) : fExpr(mix(mix(h, 12), 2), e.fun.e);
        h = mix(h, e.args.length);
        for (const a of e.args) h = fExpr(h, a);
        return h;
      case 'dot': return foldStr(fExpr(mix(h, 13), e.e), e.field);
      case 'postinc': return fExpr(mix(h, 14), e.e);
      case 'postdec': return fExpr(mix(h, 15), e.e);
      case 'comma': return fExpr(fExpr(mix(h, 16), e.l), e.r);
      default: throw new Error(`bad expr ${e.k}`);
    }
  }
  function fInit(h, ini) {
    if (ini.k === 'simple') return fExpr(mix(h, 1), ini.e);
    h = mix(mix(h, 2), ini.list.length);
    for (const x of ini.list) h = fInit(h, x);
    return h;
  }
  function fOptInit(h, ini) { return ini ? fInit(mix(h, 1), ini) : mix(h, 0); }
  function fProto(h, fp) {
    h = foldStr(fFst(h, fp.ty), fp.name);
    h = mix(h, fp.params.length);
    for (const p of fp.params) {
      if (p.k === 'named') h = fArrId(fType(fOptQual(mix(h, 1), p.qual), p.ty), p.ident);
      else h = fType(fOptQual(mix(h, 2), p.qual), p.ty);
    }
    return h;
  }
  function fDecl(h, d) {
    if (d.k === 'proto') return fProto(mix(h, 1), d.proto);
    if (d.k === 'idl') {
      h = fFst(mix(h, 2), d.head.ty);
      h = foldOptStr(h, d.head.name);
      h = fOptArray(h, d.head.arr);
      h = fOptInit(h, d.head.init);
      h = mix(h, d.tail.length);
      for (const sd of d.tail) h = fOptInit(fArrId(h, sd.ident), sd.init);
      return h;
    }
    if (d.k === 'prec') return fType(mix(mix(h, 3), d.pq), d.ty);
    if (d.k === 'block') {
      h = foldStr(fQual(mix(h, 4), d.qual), d.name);
      h = mix(h, d.fields.length);
      for (const f of d.fields) h = fField(h, f);
      return d.ident ? fArrId(mix(h, 1), d.ident) : mix(h, 0);
    }
    if (d.k === 'global') {
      h = mix(fQual(mix(h, 5), d.qual), d.idents.length);
      for (const id of d.idents) h = foldStr(h, id);
      return h;
    }
    throw new Error(`bad decl ${d.k}`);
  }
  function fCond(h, c) { return fExpr(mix(h, 1), c.e); }
  function fStmt(h, s) {
    switch (s.k) {
      case 'compound':
        h = mix(mix(h, 1), s.stmts.length);
        for (const x of s.stmts) h = fStmt(h, x);
        return h;
      case 'decl': return fDecl(mix(h, 2), s.d);
      case 'expr': return fOptExpr(mix(h, 3), s.e);
      case 'if':
        if (!s.elseS) return fStmt(fExpr(mix(mix(h, 4), 1), s.cond), s.thenS);
        return fStmt(fStmt(fExpr(mix(mix(h, 4), 2), s.cond), s.thenS), s.elseS);
      case 'switch':
        h = mix(fExpr(mix(h, 5), s.head), s.body.length);
        for (const x of s.body) h = fStmt(h, x);
        return h;
      case 'case': return fExpr(mix(mix(h, 6), 1), s.e);
      case 'default': return mix(mix(h, 6), 2);
      case 'while': return fStmt(fCond(mix(h, 7), s.cond), s.body);
      case 'dowhile': return fExpr(fStmt(mix(h, 8), s.body), s.cond);
      case 'for':
        h = s.init.k === 'expr' ? fOptExpr(mix(mix(h, 9), 1), s.init.e) : fDecl(mix(mix(h, 9), 2), s.init.d);
        h = s.cond ? fCond(mix(h, 1), s.cond) : mix(h, 0);
        h = fOptExpr(h, s.post);
        return fStmt(h, s.body);
      case 'jump':
        if (s.j === 3) return fOptExpr(mix(mix(h, 10), 3), s.e);
        return mix(mix(h, 10), s.j);
      default: throw new Error(`bad stmt ${s.k}`);
    }
  }
  function fPp(h, pp) {
    switch (pp.k) {
      case 'define_obj': return foldStr(foldStr(mix(h, 1), pp.ident), pp.value);
      case 'define_fn':
        h = mix(foldStr(mix(h, 2), pp.ident), pp.args.length);
        for (const a of pp.args) h = foldStr(h, a);
        return foldStr(h, pp.value);
      case 'else': return mix(h, 3);
      case 'elif': return foldStr(mix(h, 4), pp.cond);
      case 'endif': return mix(h, 5);
      case 'error': return foldStr(mix(h, 6), pp.msg);
      case 'if': return foldStr(mix(h, 7), pp.cond);
      case 'ifdef': return foldStr(mix(h, 8), pp.ident);
      case 'ifndef': return foldStr(mix(h, 9), pp.ident);
      case 'pragma': return foldStr(mix(h, 12), pp.cmd);
      case 'undef': return foldStr(mix(h, 13), pp.name);
      case 'version': return mix(mix(mix(h, 14), pp.version), pp.profile);
      case 'extension':
        h = pp.name === 'all' ? mix(mix(h, 15), 1) : foldStr(mix(mix(h, 15), 2), pp.name);
        return mix(h, pp.beh);
      default: throw new Error(`bad pp ${pp.k}`);
    }
  }

  let h = mix(hIn, exts.length);
  for (const e of exts) {
    if (e.ext === 'pp') h = fPp(mix(h, 1), e.pp);
    else if (e.ext === 'funcdef') {
      h = fProto(mix(h, 2), e.proto);
      h = mix(h, e.body.length);
      for (const s of e.body) h = fStmt(h, s);
    } else h = fDecl(mix(h, 3), e.d);
  }
  return h;
}

// ---------------------------------------------------------------------------
// Build all 24 Shaders, Frame Stream, Compute Oracle Checksum & Write Fixture
// ---------------------------------------------------------------------------

const shaders = [];
const families = [
  ['vertex_pbr', genVertexPbr],
  ['fragment_pbr_ggx', genFragmentPbr],
  ['raymarch_sdf', genRaymarchSdf],
  ['postprocess_bloom_ssao', genPostProcess],
  ['compute_scan_sort', genComputeScanSort],
  ['compute_fft_particles', genComputeFftParticles],
];

for (const [name, fn] of families) {
  for (let v = 0; v < 4; v++) {
    shaders.push({ label: `${name}_v${v}`, src: fn(v) });
  }
}

const chunks = [];
let oracleHash = FNV_OFFSET;
let totalSrcBytes = 0;

for (let i = 0; i < shaders.length; i++) {
  const { label, src } = shaders[i];
  const utf8 = Buffer.from(src, 'utf8');
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32LE(utf8.length, 0);
  chunks.push(hdr, utf8);
  totalSrcBytes += utf8.length;

  oracleHash = mix(oracleHash, utf8.length);
  oracleHash = parseAndFoldJs(oracleHash, src);
  if (process.argv.includes('--verbose')) {
    console.log(`  [${String(i).padStart(2, '0')}] ${label}: ${utf8.length} bytes`);
  }
}

oracleHash = mix(oracleHash, shaders.length);
if (oracleHash === REJECTED) oracleHash ^= 1n;

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(`Wrote ${OUT_PATH}`);
console.log(`Shaders:  ${shaders.length} (6 families x 4 variants)`);
console.log(`Size:     ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB; source=${totalSrcBytes} bytes)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Checksum: 0x${oracleHash.toString(16).padStart(16, '0')} (${oracleHash.toString(10)})`);
