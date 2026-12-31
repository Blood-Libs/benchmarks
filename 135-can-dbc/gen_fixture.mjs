#!/usr/bin/env node
// Deterministic fixture generator and independent FNV-1a oracle for 135-can-dbc.
// Generates 4 realistic automotive Vector CANdb++ `.dbc` databases framed with u32_be
// lengths (~180-210 KiB total):
//   1) powertrain  — Engine, Transmission, Inverter, Torque Control (40 messages)
//   2) adas        — Radar, Front Camera, Object Fusion, Lane Keep w/ multiplexers (40 messages)
//   3) battery_bms — HV Battery Pack, Cell Voltages (CAN-FD 64B, multiplexers, f32/f64) (40 messages)
//   4) chassis     — ABS, ESP, Steering, Suspension (Extended 29-bit CAN IDs, BO_TX_BU_, SIG_GROUP_) (40 messages)
// Total: 160 BO_ messages, ~1,120 SG_ signals (Intel @1 & Motorola @0, signed & unsigned,
// multiplexers M/mN/SG_MUL_VAL_, binary-exact power-of-2 factors & offsets), CM_, BA_DEF_,
// BA_DEF_DEF_, BA_, VAL_, SIG_VALTYPE_, BO_TX_BU_, SIG_GROUP_.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function pick(arr) {
  return arr[nextRange(arr.length)];
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping oracle (exact parity with Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (v & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldStr(h, s) {
  const bytes = Buffer.from(s, "utf8");
  let acc = mix(h, BigInt(bytes.length));
  return foldBytes(acc, bytes);
}
function f64ToBits(v) {
  const b = Buffer.allocUnsafe(8);
  b.writeDoubleLE(v, 0);
  return b.readBigUInt64LE(0);
}

// ---------------------------------------------------------------------------
// Exact power-of-2 factors & offsets (100% IEEE-754 exact in JS, Blood, Rust)
// ---------------------------------------------------------------------------
const EXACT_FACTORS = [
  { text: "1", val: 1.0 },
  { text: "0.5", val: 0.5 },
  { text: "0.25", val: 0.25 },
  { text: "0.125", val: 0.125 },
  { text: "0.0625", val: 0.0625 },
  { text: "0.03125", val: 0.03125 },
  { text: "0.015625", val: 0.015625 },
  { text: "0.0078125", val: 0.0078125 },
  { text: "0.00390625", val: 0.00390625 },
  { text: "2", val: 2.0 },
  { text: "4", val: 4.0 },
];

const EXACT_OFFSETS = [
  { text: "0", val: 0.0 },
  { text: "-40", val: -40.0 },
  { text: "-100", val: -100.0 },
  { text: "100", val: 100.0 },
  { text: "250", val: 250.0 },
  { text: "-12.5", val: -12.5 },
  { text: "-256", val: -256.0 },
  { text: "512", val: 512.0 },
  { text: "-0.5", val: -0.5 },
  { text: "64.25", val: 64.25 },
];

const NS_SYMBOLS = [
  "NS_DESC_",
  "CM_",
  "BA_DEF_",
  "BA_",
  "VAL_",
  "CAT_DEF_",
  "CAT_",
  "FILTER",
  "BA_DEF_DEF_",
  "EV_DATA_",
  "ENVVAR_DATA_",
  "SGTYPE_",
  "SGTYPE_VAL_",
  "BA_DEF_SGTYPE_",
  "BA_SGTYPE_",
  "SIG_TYPE_REF_",
  "VAL_TABLE_",
  "SIG_GROUP_",
  "SIG_VALTYPE_",
  "SIGTYPE_VALTYPE_",
  "BO_TX_BU_",
  "BA_DEF_REL_",
  "BA_REL_",
  "BA_DEF_DEF_REL_",
  "BU_SG_REL_",
  "BU_EV_REL_",
  "BU_BO_REL_",
  "SG_MUL_VAL_",
];

const DOMAIN_SPECS = [
  {
    name: "Powertrain",
    version: "2.4.1",
    busType: "CAN",
    nodes: ["ECM", "TCM", "INV", "VCU", "GW", "CLUSTER"],
    msgPrefixes: ["EngStatus", "TorqueReq", "TransState", "InvTelemetry", "ThermalLoop", "FuelRail", "BoostCtrl", "Driveline"],
    sigRoots: ["EngineRpm", "PedalPos", "TorqueAct", "CoolantTemp", "OilPress", "GearAct", "ClutchSlip", "DcBusVolt", "PhaseCurr", "StatorTemp", "BoostBar", "TargetRpm"],
    units: ["rpm", "Nm", "degC", "kPa", "%", "V", "A", "rad/s", ""],
    extendedBase: false,
    canFd: false,
    baseId: 0x100,
    msgCount: 40,
  },
  {
    name: "ADAS_Perception",
    version: "3.1.0",
    busType: "CAN FD",
    nodes: ["ADAS_DCU", "RADAR_FR", "RADAR_FL", "CAM_FRONT", "LIDAR_TOP", "GW", "EPS"],
    msgPrefixes: ["RadarObj", "CamLane", "FusionTrack", "AebCmd", "LkaSteer", "AccTarget", "FreeSpace", "SensorDiag"],
    sigRoots: ["DistLong", "DistLat", "VelRelX", "VelRelY", "ObjClass", "Confidence", "LaneCurv", "HeadingAng", "YawRate", "TtcSec", "AccelReq", "TrackId"],
    units: ["m", "m/s", "m/s2", "deg", "deg/s", "%", "s", "1/m", ""],
    extendedBase: false,
    canFd: true,
    baseId: 0x280,
    msgCount: 40,
  },
  {
    name: "Battery_BMS",
    version: "4.0.2",
    busType: "CAN FD",
    nodes: ["BMS_MASTER", "CMU_0", "CMU_1", "CMU_2", "OBC", "DCDC", "VCU", "GW"],
    msgPrefixes: ["PackStatus", "CellVoltBank", "CellTempBank", "SocSohEst", "IsoMonitor", "ContactorCtrl", "ChgLimits", "ThermalBms"],
    sigRoots: ["PackVolt", "PackCurr", "SocPct", "SohPct", "CellVMin", "CellVMax", "CellTMin", "CellTMax", "IsoOhm", "ChgPowerMax", "DchgPowerMax", "EnergyKwh"],
    units: ["V", "mV", "A", "degC", "%", "kW", "kWh", "kOhm", ""],
    extendedBase: true,
    canFd: true,
    baseId: 0x18FF1000,
    msgCount: 40,
  },
  {
    name: "Chassis_Dynamics",
    version: "1.9.5",
    busType: "CAN",
    nodes: ["ABS_ESP", "EPS", "SAS", "IMU", "SUSP_CTRL", "EPB", "GW"],
    msgPrefixes: ["WheelSpeed", "BrakePress", "SteerAngle", "ImuAccel", "YawCtrl", "AirSusp", "ParkBrake", "TpmsFrame"],
    sigRoots: ["WhlSpdFL", "WhlSpdFR", "WhlSpdRL", "WhlSpdRR", "MasterCylBar", "SteerAng", "SteerTrq", "LatAccel", "LongAccel", "RideHeight", "TirePress", "AliveCnt"],
    units: ["km/h", "bar", "deg", "Nm", "m/s2", "mm", "kPa", ""],
    extendedBase: true,
    canFd: false,
    baseId: 0x0CF00400,
    msgCount: 40,
  },
];

function generateDomainDbc(spec, domainIdx) {
  const lines = [];
  const model = {
    version: spec.version,
    nodes: [...spec.nodes],
    messages: [],
    commentsCount: 0,
    baDefCount: 0,
    baDefDefCount: 0,
    baCount: 0,
    valCount: 0,
    sigValTypeCount: 0,
    boTxBuCount: 0,
    sigGroupCount: 0,
    sgMulValCount: 0,
  };

  lines.push(`VERSION "${spec.version}"`);
  lines.push("");
  lines.push("NS_ :");
  for (const sym of NS_SYMBOLS) {
    lines.push(`    ${sym}`);
  }
  lines.push("");
  lines.push("BS_:");
  lines.push("");
  lines.push(`BU_: ${spec.nodes.join(" ")}`);
  lines.push("");

  const boTxBuLines = [];
  const cmLines = [];
  const baLines = [];
  const valLines = [];
  const sigGroupLines = [];
  const sigValTypeLines = [];
  const sgMulValLines = [];

  // Global database comment & node comments
  cmLines.push(`CM_ "${spec.name} automotive CAN database generated for ${spec.busType} bus";`);
  model.commentsCount += 1;
  for (let ni = 0; ni < spec.nodes.length; ni++) {
    const node = spec.nodes[ni];
    cmLines.push(`CM_ BU_ ${node} "ECU node ${node} in ${spec.name} domain";`);
    model.commentsCount += 1;
  }

  for (let m = 0; m < spec.msgCount; m++) {
    const useExt = spec.extendedBase ? (m % 5 !== 4) : (m % 6 === 5);
    let rawId;
    if (useExt) {
      const ext29 = ((spec.baseId & 0x1fffffff) + m * 17 + domainIdx * 4096) & 0x1fffffff;
      rawId = (ext29 | 0x80000000) >>> 0;
    } else {
      rawId = (0x100 + domainIdx * 128 + m * 3) & 0x7ff;
    }

    const msgName = `${spec.msgPrefixes[m % spec.msgPrefixes.length]}_${String(m).padStart(2, "0")}`;
    const dlc = spec.canFd ? (m % 3 === 0 ? 64 : m % 3 === 1 ? 32 : 16) : 8;
    const isPlaceholderTx = m % 9 === 0;
    const txNode = isPlaceholderTx ? "Vector__XXX" : spec.nodes[m % spec.nodes.length];
    const txModel = isPlaceholderTx ? null : txNode;

    // Multiplexed message every 5th frame
    const isMuxMsg = m % 5 === 2;
    const sigCount = isMuxMsg ? 8 : 6 + (m % 3); // average ~7 signals/msg -> ~1120 total

    lines.push(`BO_ ${rawId} ${msgName}: ${dlc} ${txNode}`);

    const signals = [];
    const muxSwitchName = `${msgName}_Mux`;

    for (let s = 0; s < sigCount; s++) {
      let sigName;
      let muxKind = 0; // 0=Plain, 1=Multiplexor, 2=MultiplexedSignal(n)
      let muxVal = 0;
      let startBit;
      let sigSize;
      let byteOrder; // 0=BigEndian, 1=LittleEndian
      let valueType; // 0=Signed, 1=Unsigned
      let factorObj;
      let offsetObj;
      let unit;
      let isFloat32 = false;
      let isFloat64 = false;

      if (isMuxMsg && s === 0) {
        sigName = muxSwitchName;
        muxKind = 1;
        startBit = 0;
        sigSize = 8;
        byteOrder = 1;
        valueType = 1;
        factorObj = EXACT_FACTORS[0];
        offsetObj = EXACT_OFFSETS[0];
        unit = "";
      } else if (isMuxMsg && s >= 2) {
        const branch = s - 2;
        sigName = `${spec.sigRoots[(m + s) % spec.sigRoots.length]}_M${branch}_${s}`;
        muxKind = 2;
        muxVal = branch;
        startBit = 16 + (branch % 2) * 16;
        sigSize = 16;
        byteOrder = s % 2 === 0 ? 1 : 0;
        if (byteOrder === 0) {
          // Valid Motorola MSB start_bit aligned to byte MSB
          startBit = ((startBit / 8) | 0) * 8 + 7;
        }
        valueType = s % 3 === 0 ? 0 : 1;
        factorObj = pick(EXACT_FACTORS);
        offsetObj = pick(EXACT_OFFSETS);
        unit = pick(spec.units);

        // Emit SG_MUL_VAL_ for select multiplexed signals
        if (s === 2 || s === 3) {
          sgMulValLines.push(
            s === 2
              ? `SG_MUL_VAL_ ${rawId} ${sigName} ${muxSwitchName} ${branch}-${branch};`
              : `SG_MUL_VAL_ ${rawId} ${sigName} ${muxSwitchName} ${branch}-${branch}, ${branch + 8}-${branch + 10};`
          );
          model.sgMulValCount += 1;
        }
      } else {
        sigName = `${spec.sigRoots[(m * 3 + s) % spec.sigRoots.length]}_${m}_${s}`;
        muxKind = 0;
        byteOrder = (m + s) % 2 === 0 ? 1 : 0;

        // Exercise IEEE f32 / f64 on CAN-FD frames
        if (spec.canFd && s === 1 && m % 4 === 0) {
          isFloat32 = true;
          sigSize = 32;
          byteOrder = 1;
          valueType = 0;
          startBit = 64;
          factorObj = EXACT_FACTORS[0];
          offsetObj = EXACT_OFFSETS[0];
          unit = pick(spec.units);
        } else if (spec.canFd && dlc >= 32 && s === 2 && m % 8 === 0) {
          isFloat64 = true;
          sigSize = 64;
          byteOrder = 1;
          valueType = 0;
          startBit = 128;
          factorObj = EXACT_FACTORS[0];
          offsetObj = EXACT_OFFSETS[0];
          unit = pick(spec.units);
        } else {
          const sizes = [1, 4, 8, 10, 12, 16, 16, 20];
          sigSize = sizes[(m + s) % sizes.length];
          const maxBytes = dlc;
          const byteSlot = (s * (spec.canFd ? 2 : 1)) % Math.max(1, maxBytes - 3);
          if (byteOrder === 1) {
            startBit = byteSlot * 8 + ((s * 3) % 4);
            if (startBit + sigSize > dlc * 8) {
              startBit = Math.max(0, dlc * 8 - sigSize);
            }
          } else {
            // Motorola MSB at bit 7 of byteSlot (always fits cleanly)
            startBit = byteSlot * 8 + 7;
          }
          valueType = (m + s) % 3 === 0 ? 0 : 1;
          factorObj = pick(EXACT_FACTORS);
          offsetObj = pick(EXACT_OFFSETS);
          unit = pick(spec.units);
        }
      }

      // Receivers: 0 (Vector__XXX), 1, or 2 ECUs
      const rxMode = (m + s) % 4;
      let rxList;
      let rxText;
      if (rxMode === 0) {
        rxList = [];
        rxText = "Vector__XXX";
      } else if (rxMode === 1 || rxMode === 2) {
        const r0 = spec.nodes[(m + s + 1) % spec.nodes.length];
        rxList = [r0];
        rxText = r0;
      } else {
        const r0 = spec.nodes[(m + s + 1) % spec.nodes.length];
        const r1 = spec.nodes[(m + s + 2) % spec.nodes.length];
        rxList = r0 === r1 ? [r0] : [r0, r1];
        rxText = rxList.join(",");
      }

      const minVal = valueType === 0 ? -500 : 0;
      const maxVal = valueType === 0 ? 500 : (1 << Math.min(sigSize, 16)) - 1;
      const muxStr = muxKind === 1 ? " M" : muxKind === 2 ? ` m${muxVal}` : "";
      const boChar = byteOrder === 0 ? "0" : "1";
      const vtChar = valueType === 0 ? "-" : "+";

      lines.push(
        ` SG_ ${sigName}${muxStr} : ${startBit}|${sigSize}@${boChar}${vtChar} (${factorObj.text},${offsetObj.text}) [${minVal}|${maxVal}] "${unit}" ${rxText}`
      );

      signals.push({
        name: sigName,
        muxKind,
        muxVal,
        startBit,
        size: sigSize,
        byteOrder,
        valueType,
        factor: factorObj.val,
        offset: offsetObj.val,
        unit,
        receivers: rxList,
      });

      // Signal metadata
      if (s === 0 || (s === 3 && m % 2 === 0)) {
        const multi = s === 3 && m % 4 === 0
          ? `Signal ${sigName} in ${msgName}\nScaled by ${factorObj.text} with offset ${offsetObj.text}`
          : `Signal ${sigName} telemetry for ${msgName}`;
        cmLines.push(`CM_ SG_ ${rawId} ${sigName} "${multi}";`);
        model.commentsCount += 1;
      }
      if (s === 0 && !isMuxMsg) {
        baLines.push(`BA_ "GenSigStartValue" SG_ ${rawId} ${sigName} ${s * 4};`);
        model.baCount += 1;
      }
      if (sigSize <= 4 || (isMuxMsg && s === 0)) {
        valLines.push(`VAL_ ${rawId} ${sigName} 0 "Init" 1 "Active" 2 "Degraded" 3 "Fault";`);
        model.valCount += 1;
      }
      if (isFloat32) {
        sigValTypeLines.push(`SIG_VALTYPE_ ${rawId} ${sigName} : 1;`);
        model.sigValTypeCount += 1;
      } else if (isFloat64) {
        sigValTypeLines.push(`SIG_VALTYPE_ ${rawId} ${sigName} : 2;`);
        model.sigValTypeCount += 1;
      }
    }

    lines.push("");

    model.messages.push({
      rawId,
      name: msgName,
      size: dlc,
      transmitter: txModel,
      signals,
    });

    // Message-level metadata
    if (m % 2 === 0) {
      cmLines.push(`CM_ BO_ ${rawId} "${spec.name} cyclic CAN frame ${msgName}";`);
      model.commentsCount += 1;
    }
    if (m % 7 === 0) {
      const tx0 = spec.nodes[m % spec.nodes.length];
      const tx1 = spec.nodes[(m + 1) % spec.nodes.length];
      boTxBuLines.push(`BO_TX_BU_ ${rawId} : ${tx0},${tx1};`);
      model.boTxBuCount += 1;
    }
    if (m % 4 === 0 && signals.length >= 3) {
      sigGroupLines.push(
        `SIG_GROUP_ ${rawId} ${msgName}_Grp 1 : ${signals[0].name} ${signals[1].name} ${signals[2].name};`
      );
      model.sigGroupCount += 1;
    }
    const cycleMs = (m % 4 === 0 ? 10 : m % 4 === 1 ? 20 : m % 4 === 2 ? 50 : 100);
    baLines.push(`BA_ "GenMsgCycleTime" BO_ ${rawId} ${cycleMs};`);
    model.baCount += 1;
    if (spec.canFd && m % 3 === 0) {
      baLines.push(`BA_ "VFrameFormat" BO_ ${rawId} 14;`);
      model.baCount += 1;
    }
  }

  // Emit sections in canonical Vector DBC order
  if (boTxBuLines.length > 0) {
    lines.push(...boTxBuLines);
    lines.push("");
  }
  lines.push(...cmLines);
  lines.push("");

  // BA_DEF_
  const baDefLines = [
    `BA_DEF_  "DBName" STRING ;`,
    `BA_DEF_  "BusType" STRING ;`,
    `BA_DEF_ BU_  "NmStationAddress" HEX 0 255;`,
    `BA_DEF_ BO_  "GenMsgCycleTime" INT 0 65535;`,
    `BA_DEF_ BO_  "GenMsgSendType" ENUM  "Cyclic","Event","IfActive","NoMsgSendType";`,
    `BA_DEF_ BO_  "VFrameFormat" ENUM  "StandardCAN","ExtendedCAN","reserved","J1939PG","StandardCAN_FD","ExtendedCAN_FD";`,
    `BA_DEF_ SG_  "GenSigStartValue" FLOAT -1000 1000;`,
  ];
  model.baDefCount = baDefLines.length;
  lines.push(...baDefLines);

  // BA_DEF_DEF_
  const baDefDefLines = [
    `BA_DEF_DEF_  "DBName" "";`,
    `BA_DEF_DEF_  "BusType" "${spec.busType}";`,
    `BA_DEF_DEF_  "NmStationAddress" 0;`,
    `BA_DEF_DEF_  "GenMsgCycleTime" 20;`,
    `BA_DEF_DEF_  "GenMsgSendType" "Cyclic";`,
    `BA_DEF_DEF_  "VFrameFormat" "StandardCAN";`,
    `BA_DEF_DEF_  "GenSigStartValue" 0;`,
  ];
  model.baDefDefCount = baDefDefLines.length;
  lines.push(...baDefDefLines);

  // Database + Node BA_
  const headBaLines = [
    `BA_ "DBName" "${spec.name}";`,
    `BA_ "BusType" "${spec.busType}";`,
  ];
  for (let ni = 0; ni < spec.nodes.length; ni++) {
    headBaLines.push(`BA_ "NmStationAddress" BU_ ${spec.nodes[ni]} ${16 + ni};`);
  }
  model.baCount += headBaLines.length;
  lines.push(...headBaLines);
  lines.push(...baLines);
  lines.push("");

  if (valLines.length > 0) {
    lines.push(...valLines);
    lines.push("");
  }
  if (sigGroupLines.length > 0) {
    lines.push(...sigGroupLines);
    lines.push("");
  }
  if (sigValTypeLines.length > 0) {
    lines.push(...sigValTypeLines);
    lines.push("");
  }
  if (sgMulValLines.length > 0) {
    lines.push(...sgMulValLines);
    lines.push("");
  }

  return { text: lines.join("\n"), model };
}

function foldDbcModel(h0, m) {
  let h = foldStr(h0, m.version);
  h = mix(h, BigInt(m.nodes.length));
  for (const node of m.nodes) {
    h = foldStr(h, node);
  }
  h = mix(h, BigInt(m.messages.length));
  for (const msg of m.messages) {
    h = mix(h, BigInt(msg.rawId >>> 0));
    h = foldStr(h, msg.name);
    h = mix(h, BigInt(msg.size));
    if (msg.transmitter !== null) {
      h = mix(h, 1n);
      h = foldStr(h, msg.transmitter);
    } else {
      h = mix(h, 0n);
    }
    h = mix(h, BigInt(msg.signals.length));
    for (const sig of msg.signals) {
      h = foldStr(h, sig.name);
      if (sig.muxKind === 0) {
        h = mix(h, 0n);
      } else if (sig.muxKind === 1) {
        h = mix(h, 1n);
      } else if (sig.muxKind === 2) {
        h = mix(h, 2n);
        h = mix(h, BigInt(sig.muxVal));
      } else {
        h = mix(h, 3n);
        h = mix(h, BigInt(sig.muxVal));
      }
      h = mix(h, BigInt(sig.startBit));
      h = mix(h, BigInt(sig.size));
      h = mix(h, BigInt(sig.byteOrder));
      h = mix(h, BigInt(sig.valueType));
      h = mix(h, f64ToBits(sig.factor));
      h = mix(h, f64ToBits(sig.offset));
      h = foldStr(h, sig.unit);
      h = mix(h, BigInt(sig.receivers.length));
      for (const rx of sig.receivers) {
        h = foldStr(h, rx);
      }
    }
  }
  h = mix(h, BigInt(m.commentsCount));
  h = mix(h, BigInt(m.baDefCount));
  h = mix(h, BigInt(m.baDefDefCount));
  h = mix(h, BigInt(m.baCount));
  h = mix(h, BigInt(m.valCount));
  h = mix(h, BigInt(m.sigValTypeCount));
  h = mix(h, BigInt(m.boTxBuCount));
  h = mix(h, BigInt(m.sigGroupCount));
  h = mix(h, BigInt(m.sgMulValCount));
  return h;
}

// Generate all 4 DBC databases and pack with u32_be length prefixes
const chunks = [];
let h = FNV_OFFSET;
let totalMsgs = 0;
let totalSigs = 0;
let totalCm = 0;
let totalBaDef = 0;
let totalBa = 0;
let totalVal = 0;
let totalSigValType = 0;
let totalBoTxBu = 0;
let totalSigGroup = 0;
let totalSgMulVal = 0;

for (let i = 0; i < DOMAIN_SPECS.length; i++) {
  const { text, model } = generateDomainDbc(DOMAIN_SPECS[i], i);
  const bytes = Buffer.from(text, "utf8");
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32BE(bytes.length, 0);
  chunks.push(hdr, bytes);

  h = foldDbcModel(h, model);
  totalMsgs += model.messages.length;
  for (const msg of model.messages) totalSigs += msg.signals.length;
  totalCm += model.commentsCount;
  totalBaDef += model.baDefCount;
  totalBa += model.baCount;
  totalVal += model.valCount;
  totalSigValType += model.sigValTypeCount;
  totalBoTxBu += model.boTxBuCount;
  totalSigGroup += model.sigGroupCount;
  totalSgMulVal += model.sgMulValCount;
}

h = mix(h, BigInt(DOMAIN_SPECS.length));

const outBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, outBuf);

const sha256 = createHash("sha256").update(outBuf).digest("hex");
console.log(`Wrote ${OUT_PATH}`);
console.log(`Bytes:        ${outBuf.length} (${(outBuf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:      ${sha256}`);
console.log(`Databases:    ${DOMAIN_SPECS.length}`);
console.log(`Messages BO_: ${totalMsgs}`);
console.log(`Signals  SG_: ${totalSigs}`);
console.log(`Comments CM_: ${totalCm}`);
console.log(`BA_DEF_:      ${totalBaDef}`);
console.log(`BA_:          ${totalBa}`);
console.log(`VAL_:         ${totalVal}`);
console.log(`SIG_VALTYPE_: ${totalSigValType}`);
console.log(`BO_TX_BU_:    ${totalBoTxBu}`);
console.log(`SIG_GROUP_:   ${totalSigGroup}`);
console.log(`SG_MUL_VAL_:  ${totalSgMulVal}`);
console.log(`Oracle FNV1a: 0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
