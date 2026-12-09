import { expect, test } from 'bun:test';

import { parseVendorSpots } from '../src/build-vendors';

const point = (map: string, objects: string) =>
  `<Points><Map>${map}</Map><CentreX>2890</CentreX><CentreY>680</CentreY><CentreZ>0</CentreZ><Range>5</Range><Objects2>${objects}</Objects2></Points>`;

test('a spawner of shopkeepers who buy becomes vendor spots; others and other facets do not', () => {
  const xml = [
    point('Trammel', 'Mage:MX=1:SB=0:RT=0:TO=0:KL=0:RK=0:CA=1:DN=-1:DX=-1:SP=1:PR=-1:OBJ=alchemist:MX=1'),
    point('Trammel', 'zombie:MX=4'),
    point('Felucca', 'Mage:MX=1')
  ].join('');
  expect(parseVendorSpots(xml)).toEqual([
    { type: 'Alchemist', x: 2890, y: 680, z: 0, range: 5 },
    { type: 'Mage', x: 2890, y: 680, z: 0, range: 5 }
  ]);
});
