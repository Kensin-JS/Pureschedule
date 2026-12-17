module.exports = function (app) {
  return app.pages.concat((app.subpackages || app.subPackages || []).flatMap(pkg => pkg.pages.map(page => pkg.root + '/' + page)))
}
