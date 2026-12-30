const { Resolver } = require('node:dns');
const { Socket } = require('node:net');

// Optional for networks whose DNS resolver refuses Neon endpoint lookups.
// Change only the socket lookup. pg keeps the original host for SNI and TLS verification.
function neonStream(servers) {
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  resolver.setServers(servers.split(',').map((server) => server.trim()));

  function lookup(host, options, callback) {
    resolver.resolve4(host, (error, addresses) => {
      if (error) return callback(error);
      if (options.all) {
        return callback(null, addresses.map((address) => ({ address, family: 4 })));
      }
      callback(null, addresses[0], 4);
    });
  }

  class NeonSocket extends Socket {
    connect(port, host) {
      return super.connect({ port, host, lookup });
    }
  }

  return () => new NeonSocket();
}

module.exports = { neonStream };
