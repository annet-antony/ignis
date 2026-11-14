// Crop residues farmers in Italy commonly burn, with typical timing and the
// alternatives. Residue amounts are typical values per hectare; emission
// factors are for crop-residue burning (Akagi et al. 2011): per tonne burnt,
// about 1.59 t CO2 and 6.3 kg PM2.5. Figures are estimates for guidance.

export const EF = { co2_t_per_t: 1.585, pm25_kg_per_t: 6.26, co_kg_per_t: 102 }

export const CROPS = [
  { id: 'olive', name: 'Olive prunings', months: [11, 12, 1, 2, 3], residue: 2.0, note: 'Pruning after the olive harvest, November to March.' },
  { id: 'vine', name: 'Vine prunings', months: [12, 1, 2, 3], residue: 2.0, note: 'Winter pruning of vineyards.' },
  { id: 'orchard', name: 'Orchard prunings (citrus, fruit, nuts)', months: [11, 12, 1, 2, 3, 4], residue: 2.5, note: 'Winter and early-spring pruning.' },
  { id: 'wheat', name: 'Wheat / cereal stubble', months: [6, 7, 8, 9], residue: 3.0, note: 'After the harvest; stubble burning is restricted or banned in many areas and under CAP conditionality.' },
  { id: 'rice', name: 'Rice straw', months: [9, 10, 11], residue: 6.0, note: 'After the autumn harvest (Po Valley).' },
  { id: 'vegetables', name: 'Vegetable and greenhouse residues', months: [3, 4, 5, 9, 10, 11], residue: 1.5, note: 'Between crop cycles.' },
]

export const ALTERNATIVES = [
  { id: 'mulch', name: 'Shred and mulch in the field', crops: ['olive', 'vine', 'orchard', 'vegetables'], saves: 1, text: 'A tractor-mounted shredder turns prunings into mulch that keeps soil moist, adds organic matter and cuts erosion. No permit or burn window needed.' },
  { id: 'incorporate', name: 'Incorporate into the soil', crops: ['wheat', 'rice', 'vegetables'], saves: 1, text: 'Chop and plough stubble or straw back in. It returns nutrients and carbon to the soil.' },
  { id: 'chip', name: 'Chip for biomass or pellets', crops: ['olive', 'vine', 'orchard'], saves: 0.9, text: 'Chipped prunings can be sold or given to local biomass boilers and pellet makers.' },
  { id: 'bale', name: 'Bale for bedding or energy', crops: ['wheat', 'rice'], saves: 0.9, text: 'Straw bales for animal bedding, mushroom growing or biogas plants.' },
  { id: 'compost', name: 'Compost', crops: ['olive', 'vine', 'orchard', 'vegetables', 'rice'], saves: 0.95, text: 'Shred and compost with manure or green waste; a cooperative compost site can take it.' },
  { id: 'biochar', name: 'Make biochar', crops: ['olive', 'vine', 'orchard'], saves: 0.6, text: 'A low-smoke kiln turns woody prunings into biochar that stores carbon in the soil for centuries.' },
]

export const INCENTIVES = [
  { name: 'CAP Strategic Plan for Italy (eco-schemes and rural development)', url: 'https://agriculture.ec.europa.eu/cap-my-country/cap-strategic-plans/italy_en' },
  { name: 'Ministry of Agriculture (MASAF)', url: 'https://www.masaf.gov.it' },
]

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// Field area in hectares from a [lon, lat] ring (spherical excess is negligible at field scale).
export function polygonHa(ring) {
  if (!ring || ring.length < 3) return null
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * (Math.PI / 180)
  const mx = 111320 * Math.cos(lat0)
  const my = 110540
  let a = 0
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % ring.length]
    a += x1 * mx * (y2 * my) - x2 * mx * (y1 * my)
  }
  return Math.abs(a) / 2 / 10000
}
