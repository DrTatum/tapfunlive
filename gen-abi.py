import json
import os
HERE=os.path.dirname(os.path.abspath(__file__))
O=os.path.join(HERE,'contracts/out')
D=os.path.join(HERE,'web/src/abi')
def load(sol,name): return json.load(open(f'{O}/{sol}/{name}.json'))
def write(fn, parts):
    with open(f'{D}/{fn}','w') as f:
        for var,(sol,name,kind) in parts.items():
            j=load(sol,name)
            if kind=='abi': f.write(f'export const {var} = {json.dumps(j["abi"])} as const;\n')
            else: f.write(f'export const {var} = "{j["bytecode"]["object"]}" as `0x${{string}}`;\n')
write('factory.ts',{'factoryAbi':('TapLauncherFactory.sol','TapLauncherFactory','abi'),'factoryBytecode':('TapLauncherFactory.sol','TapLauncherFactory','bin')})
write('launcher.ts',{'launcherAbi':('TapLauncher.sol','TapLauncher','abi')})
write('tapRouter.ts',{'tapRouterAbi':('TapRouter.sol','TapRouter','abi'),'tapRouterBytecode':('TapRouter.sol','TapRouter','bin')})
write('house.ts',{'houseVaultAbi':('HouseVault.sol','HouseVault','abi'),'houseVaultFactoryAbi':('HouseVault.sol','HouseVaultFactory','abi'),'houseVaultFactoryBytecode':('HouseVault.sol','HouseVaultFactory','bin'),'houseVoteAbi':('HouseVote.sol','HouseVote','abi'),'houseVoteBytecode':('HouseVote.sol','HouseVote','bin')})
