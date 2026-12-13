const crypto = require('crypto');
const { scheduleCompanySync } = require('../ai/rag/indexer');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const Company = require('../models/Company');
const { pick } = require('../utils/http');
const { broadcastMarketplace } = require('../socket');
const { suggestionsFor } = require('../ai/offline/serviceSuggestions');

const FIELDS = ['name', 'category', 'price', 'durationMinutes', 'status', 'description', 'kind', 'unit'];
const { itemNameProblem, plainTextProblem, numberProblem, firstProblem, cleanName } = require('../utils/credentials');

/** Checks a catalogue item's fields; on create the name, category and price are required. */
function serviceProblem(data, creating) {
  if (['name', 'category', 'description', 'kind', 'unit', 'status'].some((key) => data[key] !== undefined && typeof data[key] !== 'string')) return 'Some fields have an invalid format';
  return firstProblem(
    creating || data.name !== undefined ? itemNameProblem(data.name, { label: 'Name' }) : null,
    creating || data.category !== undefined ? itemNameProblem(data.category, { label: 'Category', max: 60 }) : null,
    creating || data.price !== undefined ? numberProblem(data.price, { label: 'Price (PKR)', min: 0, max: 10000000 }) : null,
    data.durationMinutes !== undefined ? numberProblem(data.durationMinutes, { label: 'Duration (minutes)', min: 15, max: 10080, integer: true }) : null,
    itemNameProblem(data.unit, { label: 'Price unit', required: false, max: 40 }),
    plainTextProblem(data.description, { label: 'Description', max: 800 }),
    data.kind !== undefined && !['service', 'product'].includes(data.kind) ? 'Type must be service or product' : null,
    data.status !== undefined && !['Active', 'Inactive'].includes(data.status) ? 'Status must be Active or Inactive' : null,
  );
}

function cleanService(data) {
  if (data.name !== undefined) data.name = cleanName(data.name);
  for (const key of ['category', 'unit', 'description']) if (data[key] !== undefined) data[key] = data[key].trim();
  if (data.price !== undefined) data.price = Number(data.price);
  if (data.durationMinutes !== undefined) data.durationMinutes = Number(data.durationMinutes);
  return data;
}

exports.getServices = async (req, res) => {
  if (req.user?.role === 'company' && req.user.company?.approvalStatus !== 'approved') {
    return res.status(403).json({ message: 'Company approval is required before accessing operations' });
  }
  let companyId = req.user?.role === 'company' ? req.user.company?._id || req.user.company : req.query.companyId;
  if (!companyId && req.query.company) companyId = req.query.company;
  if (!companyId) return res.status(400).json({ message: 'companyId is required' });
  const companyFilter = mongoose.isValidObjectId(companyId)
    ? { _id: companyId }
    : { slug: String(companyId).trim().toLowerCase() };
  const company = await Company.findOne(companyFilter).lean();
  if (!company || (req.user?.role !== 'company' && company.approvalStatus !== 'approved')) return res.status(404).json({ message: 'Company not found' });
  const query = { company: company._id };
  if (req.user?.role !== 'company') query.status = 'Active';
  return res.json({ services: await Service.find(query).sort({ name: 1 }).lean() });
};

exports.createService = async (req, res) => {
  const data = pick(req.body, FIELDS);
  const problem = serviceProblem(data, true);
  if (problem) return res.status(400).json({ message: problem });
  cleanService(data);
  const service = await Service.create({ ...data, company: req.company._id, serviceId: `SVC-${crypto.randomInt(100000, 999999)}` });
  broadcastMarketplace('service', req.company._id);
  scheduleCompanySync(req.company._id);
  return res.status(201).json({ service });
};

exports.updateService = async (req, res) => {
  const updates = pick(req.body, FIELDS);
  const problem = serviceProblem(updates, false);
  if (problem) return res.status(400).json({ message: problem });
  cleanService(updates);
  const service = await Service.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, updates, { new: true, runValidators: true });
  if (!service) return res.status(404).json({ message: 'Service not found' });
  broadcastMarketplace('service', req.company._id);
  scheduleCompanySync(req.company._id);
  return res.json({ service });
};

exports.deleteService = async (req, res) => {
  const service = await Service.findOneAndDelete({ _id: req.params.id, company: req.company._id });
  if (!service) return res.status(404).json({ message: 'Service not found' });
  broadcastMarketplace('service', req.company._id);
  scheduleCompanySync(req.company._id);
  return res.status(204).end();
};

// Suggested offerings for the company's business category.
exports.getTemplates = async (req, res) => {
  const company = await Company.findById(req.company._id).lean();
  return res.json(await suggestionsFor(company));
};

// Adds the chosen suggestions (all of them by default) that the company does not have yet.
exports.applyTemplates = async (req, res) => {
  const company = await Company.findById(req.company._id).lean();
  const wanted = Array.isArray(req.body.names) ? new Set(req.body.names.map((name) => String(name).toLowerCase())) : null;
  const { templates } = await suggestionsFor(company);
  const fields = ({ name, category, price, durationMinutes, kind, unit, description }) => ({
    name: cleanName(String(name)).slice(0, 120), category: String(category || 'General').slice(0, 80), price: Math.max(0, Number(price) || 0),
    durationMinutes: Math.min(Math.max(Number(durationMinutes) || 60, 15), 10080), kind: kind === 'product' ? 'product' : 'service', unit: String(unit || '').slice(0, 40), description: String(description || '').slice(0, 1000),
  });
  // Without names, "add all" adds the starter set as before; with names, any picked suggestion.
  const rows = templates.filter((row) => !row.added && (wanted ? wanted.has(row.name.toLowerCase()) : row.source === 'starter')).map(fields);
  const services = rows.length ? await Service.insertMany(rows.map((row) => ({ ...row, company: req.company._id, status: 'Active', serviceId: `SVC-${crypto.randomInt(100000, 999999)}` }))) : [];
  if (services.length) { broadcastMarketplace('service', req.company._id); scheduleCompanySync(req.company._id); }
  return res.status(201).json({ services });
};
