// BSC mainnet facts used by the deploy script and the fork tests (all verified on chain 2026-12-22).
const BSC = {
  chainId: 56,
  FOUR_TOKEN_MANAGER: "0x5c952063c7fc8610ffdb798152d69f0b9550762b",
  FOUR_HELPER3: "0xf251f83e40a78868fcfa3fa4599dad6494e46034",
  FLAP_PORTAL: "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0",
  PANCAKE_V2_ROUTER: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
  PANCAKE_V2_FACTORY: "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
  WBNB: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  USDT: "0x55d398326f99059fF775485246999027B3197955",
};
const ROLES = {
  owner: "0x9AA65D42656459cDc22243C194d9EFcF84D62940", // the owner's own wallet (SPEC §6)
  treasury: "0x9AA65D42656459cDc22243C194d9EFcF84D62940",
  deployer: "0xCEA1b431ed41A4A4B0508d5aeD9344367f88e5F4", // holds no role after deploy
  feeBps: 30,
};
module.exports = { BSC, ROLES };
