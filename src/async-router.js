// Express 4 không tự bắt lỗi từ hàm async -> request bị treo.
// Router này bọc mọi handler để lỗi được chuyển tới error handler chung (server.js).
const express = require('express');

function asyncRouter() {
  const router = express.Router();
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const original = router[method].bind(router);
    router[method] = (path, ...handlers) =>
      original(path, ...handlers.map(h =>
        (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
      ));
  }
  return router;
}

module.exports = asyncRouter;
