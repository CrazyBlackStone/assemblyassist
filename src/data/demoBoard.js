import bomText from './demo/demo-bom.csv?raw'
import pnpText from './demo/demo-pnp.csv?raw'
import netlistText from './demo/demo.ipc?raw'

// A made-up 23-part board (ATtiny85 blinker with a 3.3 V regulator) so the app works with no
// uploads and no hardware. Mixed chip sizes (0402 to 1206, with 100 nF in two sizes), parts on
// both sides, polarized parts, spares, a DNP row, and an IPC-D-356 netlist.
export const demoBoardText = { name: 'Demo: ATtiny85 blinker', bomText, pnpText, netlistText }
