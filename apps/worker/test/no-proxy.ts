// Takes the shell's proxy out of this process, for the tests. test-worker.ts imports it before
// Wrangler, for its effect alone.
//
// As Wrangler loads, it reads these variables, and when one is set it gives the whole process a
// dispatcher that sends every `fetch` to the proxy (`setGlobalDispatcher` in
// wrangler-dist/cli.js of Wrangler 4.169.0). Mock Service Worker, which answers for every outside
// service, then sees a connection to the proxy rather than the request, so a mocked request
// fails, and one that no test planned for goes out through the proxy without being recorded.
// Every request the tests make is to a mock or to this computer, so none of them needs a proxy.
for (const name of ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"]) {
  delete process.env[name];
}
