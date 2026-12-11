import { rawData, transferContractMsg, hexToBytes, bytesToHex } from "../../src/chain/tron-tx.js";
import { tronAddressFromEvmBytes } from "../../src/chain/keys.js";
const from = tronAddressFromEvmBytes(Buffer.from("1d1cc22e345bfe048a27250c5b5670f51fa1e95a", "hex"));
const to = "TW9NatR1VLiQaZJHFh2JG8E9RjexWRrxRp";
const r = await (await fetch("https://nile.trongrid.io/wallet/createtransaction", { method: "POST", body: JSON.stringify({ owner_address: from, to_address: to, amount: 1234567, visible: true }) })).json() as any;
if (!r.raw_data) { console.log(r); process.exit(1); }
const rd = r.raw_data;
const mine = rawData({ refBytes: hexToBytes(rd.ref_block_bytes), refHash: hexToBytes(rd.ref_block_hash), expiration: rd.expiration, timestamp: rd.timestamp, contract: transferContractMsg(from, to, 1234567n), feeLimitSun: BigInt(rd.fee_limit ?? 0) });
console.log("node :", r.raw_data_hex);
console.log("mine :", bytesToHex(mine));
console.log("match:", r.raw_data_hex === bytesToHex(mine));

// USDT transfer (TriggerSmartContract)
{
  const { trc20ContractMsg } = await import("../../src/chain/tron-tx.js");
  const token = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
  const amount = 1_500_000n;
  const param = "000000000000000000000000" + Buffer.from((await import("../../src/chain/keys.js")).tronToEvmBytes(to)).toString("hex") + amount.toString(16).padStart(64, "0");
  const t = await (await fetch("https://nile.trongrid.io/wallet/triggersmartcontract", { method: "POST", body: JSON.stringify({ owner_address: from, contract_address: token, function_selector: "transfer(address,uint256)", parameter: param, fee_limit: 30_000_000, call_value: 0, visible: true }) })).json() as any;
  const rd = t.transaction.raw_data;
  const mine2 = rawData({ refBytes: hexToBytes(rd.ref_block_bytes), refHash: hexToBytes(rd.ref_block_hash), expiration: rd.expiration, timestamp: rd.timestamp, contract: trc20ContractMsg(from, token, to, amount), feeLimitSun: BigInt(rd.fee_limit ?? 0) });
  console.log("trc20 match:", t.transaction.raw_data_hex === bytesToHex(mine2));
  if (t.transaction.raw_data_hex !== bytesToHex(mine2)) console.log(t.transaction.raw_data_hex, "\n", bytesToHex(mine2));
}
