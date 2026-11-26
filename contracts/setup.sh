#!/usr/bin/env bash
# Fetch the same library versions the Flap example repo pins.
set -e
cd "$(dirname "$0")"
pin() { rm -rf "lib/$1"; git clone -q "$2" "lib/$1" && git -C "lib/$1" checkout -q "$3"; }
pin forge-std https://github.com/foundry-rs/forge-std 978ac6fadb62f5f0b723c996f64be52eddba6801
pin openzeppelin-contracts https://github.com/OpenZeppelin/openzeppelin-contracts dc44c9f1a4c3b10af99492eed84f83ed244203f6
pin openzeppelin-contracts-upgradeable https://github.com/OpenZeppelin/openzeppelin-contracts-upgradeable 2d081f24cac1a867f6f73d512f2022e1fa987854
pin solady https://github.com/vectorized/solady acd959aa4bd04720d640bf4e6a5c71037510cc4b
echo "libs ready — run: forge test"
