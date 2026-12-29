// Startet Stationssimulator und Gateway gemeinsam. Beide sprechen über TCP (IEC 60870-5-104)
// miteinander, genau wie bei getrenntem Start.

import { Simulator } from '../sim/simulator.js';
import { startGateway } from './gateway.js';

const sim = await new Simulator().start({ httpPort: Number(process.env.SIM_HTTP_PORT) || 8104 });
const gw = await startGateway({ port: Number(process.env.PORT) || 8080, links: sim.links(), simUrl: `http://127.0.0.1:${sim.httpPort}` });
console.log(`Stationssimulator: ${sim.stations.length} Unterstationen, IEC 104 auf den Ports ${sim.stations[0].port} bis ${sim.stations.at(-1).port}`);
console.log(`Leitstand: http://127.0.0.1:${gw.port}`);
