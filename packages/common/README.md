# <img src="https://cdn.jsdelivr.net/npm/gemwright@latest/.github/small-forge.png" align="left" alt="Forge your own shard" width="50" height="50" /> Gemwright — Forge your own shard

[gemwright.org](https://gemwright.org) · [Documentation](https://gemwright.org/docs)

## Usage

Private workspace library; no CLI commands or options.

```ts
import { emulators } from '@gemwright/common/config/shard';
```

```text
Available imports:
@gemwright/common/game/bodies
@gemwright/common/game/expansions
@gemwright/common/game/items
@gemwright/common/game/layers
@gemwright/common/game/maps
@gemwright/common/game/properties
@gemwright/common/game/skills
@gemwright/common/codecs/huffman
@gemwright/common/codecs/bwt
@gemwright/common/assets/art
@gemwright/common/assets/facet
@gemwright/common/assets/hues
@gemwright/common/assets/png
@gemwright/common/assets/skill-groups
@gemwright/common/assets/tiledata
@gemwright/common/assets/uop
@gemwright/common/config/shard
@gemwright/common/config/types
@gemwright/common/config/schema
@gemwright/common/config/compatibility
```

`game/properties` (every equipment hover line and slayer) is generated from a ServUO checkout and the client's uncompressed `Cliloc.enu`:

```sh
bun src/game/build-properties.ts --servuo <ServUO> --cliloc <Cliloc.enu>
bunx biome format --write src/game/properties.json
```

## License

MIT
