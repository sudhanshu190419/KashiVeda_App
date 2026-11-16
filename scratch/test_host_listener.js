const http = require('http');

const server = http.createServer((req, res) => {
  console.log(`Received request: ${req.method} ${req.url}`);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', from: 'host' }));
});

server.listen(54328, '0.0.0.0', () => {
  console.log('Test server listening on 0.0.0.0:54328');
});

// Auto close after 10 seconds
setTimeout(() => {
  server.close();
  console.log('Test server closed');
}, 10000);

