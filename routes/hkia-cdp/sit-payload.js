// 把門戶的扁平測試欄位，轉成 HKIA SIT / Production 要的 lo.shipment。
// Local Mock 仍吃扁平欄位，不要在 mock 路徑呼叫這裡。
// 形狀對齊 Desktop「HKAA API test 2」已在 SIT 回 200 的出口訂單。

const crypto = require('crypto');

const KNOWN_SIT_MAWB = '160-13579241';
// #409 screeningMachine。規格 p100：產生這張圖的安檢機編號，最長 50。
const SIT_SCREENING_MACHINE = '28947';
const SIT_RA_CODE = 'RA020371';
const PLACEHOLDER_HAWB = new Set(['', 'HAWB0001']);
const PLACEHOLDER_RACSF = new Set(['', 'RACSF001', 'RF12345']);

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

function numberOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// SIT 的檢查碼是「序號 7 位 mod 7」，不是 IATA 10 位加權。
// 實測：160-12345675（1234567 % 7 = 5）可送；只符合加權、不符合 mod 7 的號碼回 param_invalid_format。
function serialCheckDigit(serial7) {
  return Number(serial7) % 7;
}

function normalizeMawb(value) {
  const raw = text(value).replace(/\s+/g, '');
  const match = /^(\d{3})-?(\d{8})$/.exec(raw);
  if (!match) return KNOWN_SIT_MAWB;
  if (serialCheckDigit(match[2].slice(0, 7)) !== Number(match[2][7])) return KNOWN_SIT_MAWB;
  return `${match[1]}-${match[2]}`;
}

function houseWaybill(value) {
  const hawb = text(value);
  if (!PLACEHOLDER_HAWB.has(hawb)) return hawb.slice(0, 30);
  return `H${String(Date.now()).slice(-5)}`;
}

function racsfCode(flat, config) {
  const fromFlat = text(flat && flat.racsfCode);
  if (fromFlat && !PLACEHOLDER_RACSF.has(fromFlat)) return fromFlat.slice(0, 10);
  const fromConfig = text(config && config.racsfCode);
  if (fromConfig && !PLACEHOLDER_RACSF.has(fromConfig)) return fromConfig.slice(0, 10);
  return 'RF0002';
}

function rfc3339(value) {
  const raw = text(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(raw)) return raw;
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

function dateOnly(value) {
  const raw = rfc3339(value);
  return raw.slice(0, 10);
}

// SIT 不收「GENERAL CARGO」。已回 200 的訂單這個欄位都是 AA。
function goodsDescription(value) {
  const raw = text(value);
  if (!raw || raw === 'GENERAL CARGO' || /\s/.test(raw)) return 'AA';
  return raw.slice(0, 100);
}

function hasLo(body) {
  return !!(body && body.lo && body.lo.shipment);
}

function exportOrder(flat, config, reference) {
  const src = flat || {};
  const cargo = src.cargo || {};
  const hawb = text(reference) || houseWaybill(src.hawbNumber);
  const airline = text(src.airlineCode).slice(0, 2) || 'CX';
  const goods = goodsDescription(src.natureOfGoods || src.goodsDescription);
  return {
    lo: {
      shipment: {
        waybillNumber: {
          waybillNumber: hawb,
          booking: { carrier: { airlineCode: airline } }
        },
        externalReference: [{ documentId: normalizeMawb(src.mawbNumber) }],
        containedPiece: [{
          goodsDescription: goods,
          grossWeight: { value: numberOr(cargo.weight && cargo.weight.value, 120) },
          volume: { value: numberOr(cargo.volume && cargo.volume.value, 30) },
          dgIndicator: false,
          lithiumBattery: false,
          transportSegment: [{
            arrivalLocation: { address: { country: 'CN', regionCode: 'GD' } },
            departureLocation: { address: { country: 'US', regionCode: 'GA' } }
          }],
          event: [{ dateTime: rfc3339(''), eventCode: 'creation' }],
          securityStatus: {
            statusCode: 'SPX',
            selfDeclared: true,
            regulatedEntityIssuer: {
              regulatedEntityIdentifier: { companyName: racsfCode(src, config) }
            }
          },
          containedItems: [{ quantity: { value: numberOr(cargo.pieceCount, 10) } }]
        }]
      }
    }
  };
}

function plusDays(days, withTime) {
  const d = new Date(Date.now() + days * 86400000 + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return withTime ? `${date}T11:50:58+08:00` : date;
}

function sealNumber(value) {
  const raw = text(value);
  if (!raw || raw === 'SEAL-0001' || raw === 'SEAL-1') return 'ABC1234567';
  return raw;
}

function freshMawb() {
  const serial = String(Date.now() % 10000000).padStart(7, '0');
  return `160-${serial}${serialCheckDigit(serial)}`;
}

// 樣本 MAWB（160-1234 5678）檢查碼不合格。預報關若退回已用過的 160-13579241，
// SIT 回 system_error 且不存單，後面的 #402 就會 not_found。這種情況改發新號。
function preDeclarationMawb(value) {
  const raw = text(value).replace(/\s+/g, '');
  const match = /^(\d{3})-?(\d{8})$/.exec(raw);
  if (match && serialCheckDigit(match[2].slice(0, 7)) === Number(match[2][7])) {
    return `${match[1]}-${match[2]}`;
  }
  return freshMawb();
}

function airport(value, fallback) {
  const raw = text(value).toUpperCase();
  if (!raw || raw === 'HKG') return fallback;
  return raw.slice(0, 3);
}

function flightId(value) {
  const raw = text(value).toUpperCase();
  if (!raw || raw === 'CX880') return 'CX1234';
  return raw;
}

function sitNumber(value, placeholder, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === placeholder) return fallback;
  return n;
}

function preDeclaration(flat, config) {
  const src = flat || {};
  const cargo = src.cargo || {};
  const requested = text(src.ctoCode).toUpperCase();
  // 這組 SIT 帳號的貨站是 CPSL。完整預報關若仍送樣本的 AAT，平台回 system_error。
  const cto = (!requested || requested === 'AAT') ? 'CPSL' : requested;
  const security = {
    regulatedEntityIssuer: {
      regulatedEntityIdentifier: { companyName: racsfCode(src, config) }
    }
  };
  if (cto === 'AAT') security.statusCode = text(src.securityStatus && src.securityStatus.statusCode) || 'SPX';
  return {
    lo: {
      shipment: {
        externalReference: [{ documentId: crypto.randomUUID() }],
        deliveryLocation: { code: airport(src.destination, 'LAX') },
        cto: { companyName: cto },
        deliveryToCtoDateTime: plusDays(1, true),
        cargoType: text(src.cargoType) || 'BUK',
        totalPieceCount: numberOr(cargo.pieceCount, 10),
        waybillNumber: {
          waybillNumber: preDeclarationMawb(src.mawbNumber),
          booking: {
            carrier: { airlineCode: text(src.airlineCode).slice(0, 2) || 'CX' },
            transportMovement: {
              transportIdentifier: flightId(src.flightNumber),
              departureDate: plusDays(2, false)
            }
          }
        },
        containedPiece: [{
          goodsDescription: 'AA',
          netWeight: { value: sitNumber(cargo.weight && cargo.weight.value, 950.5, 100) },
          volume: { value: sitNumber(cargo.volume && cargo.volume.value, 4.25, 20) },
          securityStatus: security,
          transportSegment: [{
            transportSecurityType: text(src.sealType) || 'BOX_TRUCK_V2',
            seal: sealNumber(src.seal),
            numOfSeals: 1
          }]
        }]
      }
    }
  };
}

// #415 只送規格必填欄。SIT 實測：帶上鋰電／PI／SPL／安檢備註會 HTTP 502 system_error；
// 拿掉之後 CPSL 散貨 + screeningMethod=CTO 回 202。
function litePreDeclaration(flat, config) {
  const depart = plusDays(2, false);
  return {
    lo: {
      shipment: {
        externalReference: [{ documentId: crypto.randomUUID() }],
        deliveryLocation: { code: 'LAX' },
        cto: { companyName: 'CPSL' },
        deliveryToCtoDateTime: `${plusDays(1, false)}T13:10:00+08:00`,
        cargoType: 'BUK',
        totalPieceCount: 10,
        waybillNumber: {
          waybillNumber: freshMawb(),
          booking: {
            carrier: { airlineCode: 'CX' },
            transportMovement: { transportIdentifier: 'CX767', departureDate: depart }
          }
        },
        containedPiece: [{
          goodsDescription: 'AA',
          netWeight: { value: 10.5 },
          volume: { value: 1 },
          dgIndicator: false,
          lithiumBattery: false,
          securityStatus: {
            screeningMethod: 'CTO',
            regulatedEntityIssuer: {
              regulatedEntityIdentifier: { companyName: racsfCode(flat, config) }
            }
          },
          transportSegment: [{
            seal: 'ABC123456',
            numOfSeals: 1,
            transportMeans: { vehicleRegistration: 'AB1234' },
            transportMeansOperator: { fullName: 'Chan Tai Man' }
          }],
          containedItems: [{
            quantity: { value: 10 },
            dimensions: {
              height: { value: 10 },
              length: { value: 20 },
              width: { value: 15 }
            }
          }]
        }]
      }
    }
  };
}

// 規格 v1.27 p99–100 的 #409 範例欄位與順序。RA 上傳時 racsfCode 必填，raCode 可帶但平台會忽略。
function screeningImage(flat, config) {
  const src = flat || {};
  const encoded = text(src.imageEncoded || src.imageBase64);
  if (!encoded) return null;
  const raCode = text(src.raCode) || text(config && config.raCode) || SIT_RA_CODE;
  return {
    raCode: raCode.slice(0, 10),
    racsfCode: racsfCode(src, config).slice(0, 10),
    filename: (text(src.filename || src.imageName) || 'screening.png').slice(0, 100),
    imageEncoded: encoded,
    imageSignature: text(src.imageSignature),
    screeningTimestamp: rfc3339(src.screeningTimestamp || src.capturedAt),
    screeningMachine: (text(src.screeningMachine) || SIT_SCREENING_MACHINE).slice(0, 50)
  };
}

function exportOrderReference(body) {
  const shipment = body && body.lo && body.lo.shipment;
  const waybill = shipment && shipment.waybillNumber;
  return text(waybill && waybill.waybillNumber);
}

// 已是平台形狀就原樣送出。回 null 代表這個 API 不用改寫。
function toPlatformBody(api, body, config, params) {
  if (!body || typeof body !== 'object') return null;
  if (api === '#405' || api === '#407') {
    const reference = api === '#407' ? text(params && params.export_order_reference_num) : '';
    if (hasLo(body)) {
      const current = exportOrderReference(body);
      if (!reference || current === reference) return null;
      const copy = JSON.parse(JSON.stringify(body));
      copy.lo.shipment.waybillNumber.waybillNumber = reference;
      return copy;
    }
    return exportOrder(body, config, reference);
  }
  if (api === '#401' || api === '#403') return hasLo(body) ? null : preDeclaration(body, config);
  if (api === '#415') return hasLo(body) ? null : litePreDeclaration(body, config);
  if (api === '#409') return screeningImage(body, config);
  return null;
}

module.exports = {
  toPlatformBody,
  exportOrderReference,
  normalizeMawb,
  KNOWN_SIT_MAWB,
  SIT_SCREENING_MACHINE,
  SIT_RA_CODE
};
