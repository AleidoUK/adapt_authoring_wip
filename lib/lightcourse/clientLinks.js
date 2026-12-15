// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var permissions = require('../permissions');
var usermanager = require('../usermanager');

function validate(db, clientId, tenantId, next) {
  if (clientId === undefined || clientId === null || clientId === '') return next(null);
  if (typeof clientId !== 'string' || !/^[a-f0-9]{24}$/i.test(clientId)) {
    return next(new Error('Invalid light course client.'));
  }
  db.retrieve('lightcourseclient', { _id: clientId, _tenantId: tenantId }, { jsonOnly: true }, function(error, clients) {
    if (error) return next(error);
    if (!clients || clients.length !== 1 || String(clients[0]._tenantId) !== String(tenantId)) {
      return next(new Error('The selected client is unavailable.'));
    }
    var user = usermanager.getCurrentUser();
    var resource = permissions.buildResourceString(tenantId, '/api/content/lightcourseclient/' + clientId);
    permissions.hasPermission(user._id, 'read', resource, function(permissionError, allowed) {
      if (permissionError) return next(permissionError);
      if (!allowed) return next(new Error('You are not permitted to use the selected client.'));
      next(null);
    });
  });
}

function findUses(db, clientId, tenantId, next) {
  db.retrieve('lightcourse', { clientId: clientId, _tenantId: tenantId }, { jsonOnly: true }, function(error, courses) {
    if (error) return next(error);
    if (courses && courses.length) return next(null, true);
    db.retrieve('lightcoursetemplate', { 'contentSnapshot.clientId': clientId, _tenantId: tenantId },
      { jsonOnly: true }, function(templateError, templates) {
        if (templateError) return next(templateError);
        next(null, Boolean(templates && templates.length));
      });
  });
}

module.exports = { validate: validate, findUses: findUses };
