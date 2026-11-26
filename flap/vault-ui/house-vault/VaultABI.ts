import { parseAbi } from "viem";

// Tap Fun Live House Vault (one per launched token, created by the HouseVaultFactory).
export const vaultAbi = parseAbi([
  "function taxToken() view returns (address)",
  "function creator() view returns (address)",
  "function creatorTaxBps() view returns (uint16)",
  "function houseTaxBps() view returns (uint16)",
  "function taxReceived() view returns (uint256)",
  "function unsplit() view returns (uint256)",
  "function houseOwed() view returns (uint256)",
  "function creatorOwed() view returns (uint256)",
  "function buybackPool() view returns (uint256)",
  "function houseSent() view returns (uint256)",
  "function creatorPaid() view returns (uint256)",
  "function buybackFunded() view returns (uint256)",
  "function buybackSpent() view returns (uint256)",
  "function tokensBurned() view returns (uint256)",
  "function buybackCount() view returns (uint256)",
  "function nextBuybackAt() view returns (uint256)",
  "function buyback() returns (uint256 spent, uint256 bought)",
  "function sweep()",
  "function payCreator()",
  "function fund() payable",
]);
