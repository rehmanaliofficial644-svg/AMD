// cr: Abdul MD
'use strict'
Object.defineProperty(exports, "__esModule", { value: true });
const __hmDef = (m) => (m && m.__esModule ? m.default : m);
const __hmExports = {};
const axios = __hmDef(require("axios"));

async function fbdown(url) {
  try {
    const res = await axios.get(`https://api.azbry.com/api/download/facebook?url=${encodeURIComponent(url)}`);
    if (res.data && res.data.status) {
      return res.data;
    }
    return { status: false, message: "Nakaam fetch kar raha hai data se API" };
  } catch (err) {
    return { status: false, message: err.message };
  }
}



Object.defineProperty(__hmExports, "fbdown", { enumerable: true, get: () => fbdown });
Object.defineProperties(exports, Object.getOwnPropertyDescriptors(__hmExports));
