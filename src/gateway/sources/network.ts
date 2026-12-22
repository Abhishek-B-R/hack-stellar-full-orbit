import { xdr } from "@stellar/stellar-sdk";
import { rpcServer, type NetworkConfig } from "../../stellar/network.js";

export interface StorageCosts {
  readonly latestLedger: number;
  /** Bytes of live Soroban state, averaged over the network's sampling window. */
  readonly stateSizeBytes: string;
  /** State size the network aims for. Above it, rent rises steeply. */
  readonly targetSizeBytes: string;
  /** Rent for 1 kB of persistent state for 30 days, in XLM. */
  readonly persistentRentXlmPerKbMonth: number;
  /** Fee for writing 1 kB to an existing entry, in stroops. No rent is due for that. */
  readonly writeFeeStroopsPerKb: number;
  readonly advice: string;
}

const LEDGERS_PER_MONTH = 30 * 17_280;
const STROOPS_PER_XLM = 10_000_000;

async function configSetting(network: NetworkConfig, id: xdr.ConfigSettingId) {
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: id }));
  const response = await rpcServer(network).getLedgerEntries(key);
  const entry = response.entries[0];
  if (!entry || entry.val.type !== "configSetting") {
    throw new Error(`network config setting ${id.name} is not available`);
  }
  return { setting: entry.val.configSetting, latestLedger: response.latestLedger };
}

/**
 * Computes what storing data on Soroban costs right now, from the network's
 * own configuration entries.
 *
 * Rent per kB follows CAP-46: flat between a low and a high price while the
 * state is below target, then growing by `growthFactor` times that spread for
 * every target-size the state exceeds the target by.
 */
export async function storageCosts(network: NetworkConfig): Promise<StorageCosts> {
  const [cost, costExt, archival, window] = await Promise.all([
    configSetting(network, xdr.ConfigSettingId.configSettingContractLedgerCostV0),
    configSetting(network, xdr.ConfigSettingId.configSettingContractLedgerCostExtV0),
    configSetting(network, xdr.ConfigSettingId.configSettingStateArchival),
    configSetting(network, xdr.ConfigSettingId.configSettingLiveSorobanStateSizeWindow),
  ]);
  if (
    cost.setting.type !== "configSettingContractLedgerCostV0" ||
    costExt.setting.type !== "configSettingContractLedgerCostExtV0" ||
    archival.setting.type !== "configSettingStateArchival" ||
    window.setting.type !== "configSettingLiveSorobanStateSizeWindow"
  ) {
    throw new Error("unexpected network config setting type");
  }

  const ledgerCost = cost.setting.contractLedgerCost;
  const samples = window.setting.liveSorobanStateSizeWindow.map((sample) => Number(sample));
  const stateSize = samples.reduce((sum, sample) => sum + sample, 0) / Math.max(samples.length, 1);
  const target = Number(ledgerCost.sorobanStateTargetSizeBytes);
  const low = Number(ledgerCost.rentFee1KbSorobanStateSizeLow);
  const high = Number(ledgerCost.rentFee1KbSorobanStateSizeHigh);

  let rentFeePerKb: number;
  if (stateSize < target) {
    rentFeePerKb = low + ((high - low) * stateSize) / target;
  } else {
    const growth = ledgerCost.sorobanStateRentFeeGrowthFactor;
    rentFeePerKb = high + ((high - low) * (stateSize - target) * growth) / target;
  }
  rentFeePerKb = Math.max(rentFeePerKb, 1000);

  const denominator = Number(archival.setting.stateArchivalSettings.persistentRentRateDenominator);
  const monthlyStroops = (rentFeePerKb * LEDGERS_PER_MONTH) / denominator;
  const overTarget = stateSize >= target;

  return {
    latestLedger: cost.latestLedger,
    stateSizeBytes: Math.round(stateSize).toString(),
    targetSizeBytes: target.toString(),
    persistentRentXlmPerKbMonth: Number((monthlyStroops / STROOPS_PER_XLM).toFixed(4)),
    writeFeeStroopsPerKb: Number(costExt.setting.contractLedgerCostExt.feeWrite1Kb),
    advice: overTarget
      ? "Live state is above the network target, so rent for new or growing entries is in the steep part of the curve. Reuse existing entries and avoid extending TTLs in hot paths."
      : "Live state is below the network target. Rent is in the flat part of the curve.",
  };
}
