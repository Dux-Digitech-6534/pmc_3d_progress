import frappe
from frappe.sessions import get_csrf_token

no_cache = 1


def get_context(context):
	"""Sketch to 3D as a page of its own (same build as /pmc-3d). Login is required; the API checks access again."""
	if frappe.session.user == "Guest":
		frappe.local.flags.redirect_location = "/login?redirect-to=/sketch-to-3d"
		raise frappe.Redirect
	context.csrf_token = get_csrf_token()
	frappe.db.commit()  # get_csrf_token may have created the session's token
	return context
