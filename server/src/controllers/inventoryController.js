const crypto = require('crypto');
const mongoose = require('mongoose');
const Inventory = require('../models/Inventory');
const Company = require('../models/Company');
const Service = require('../models/Service');
const User = require('../models/User');
const { pick } = require('../utils/http');
const { broadcastMarketplace } = require('../socket');
const { itemNameProblem, numberProblem, firstProblem, cleanName } = require('../utils/credentials');

/** Checks a stock item's fields; on create the name and category are required. */
function inventoryProblem(data, creating) {
  if (['sku', 'name', 'category', 'unit', 'warehouse'].some((key) => data[key] !== undefined && typeof data[key] !== 'string')) return 'Some fields have an invalid format';
  return firstProblem(
    creating || data.name !== undefined ? itemNameProblem(data.name, { label: 'Item name' }) : null,
    creating || data.category !== undefined ? itemNameProblem(data.category, { label: 'Category', max: 60 }) : null,
    data.sku && !/^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/.test(data.sku.trim()) ? 'SKU can only use letters, numbers, dots, dashes and underscores (2 to 40 characters)' : null,
    data.quantity !== undefined ? numberProblem(data.quantity, { label: 'Quantity', min: 0, max: 1000000, integer: true }) : null,
    data.reorderLevel !== undefined ? numberProblem(data.reorderLevel, { label: 'Low-stock alert', min: 0, max: 1000000, integer: true }) : null,
    data.unitCost !== undefined ? numberProblem(data.unitCost, { label: 'Unit cost (PKR)', min: 0, max: 10000000 }) : null,
    data.unitPrice !== undefined ? numberProblem(data.unitPrice, { label: 'Customer price (PKR)', min: 0, max: 10000000 }) : null,
    itemNameProblem(data.unit, { label: 'Unit', required: false, max: 40 }),
    itemNameProblem(data.warehouse, { label: 'Warehouse', required: false, max: 80 }),
  );
}

function cleanInventory(data) {
  if (data.name !== undefined) data.name = cleanName(data.name);
  for (const key of ['sku', 'category', 'unit', 'warehouse']) if (data[key] !== undefined) data[key] = data[key].trim();
  for (const key of ['quantity', 'reorderLevel', 'unitCost', 'unitPrice']) if (data[key] !== undefined) data[key] = Number(data[key]);
  return data;
}

exports.getPublicInventory = async (req, res) => {
  const identifier = req.query.companyId || req.query.company || req.params.companyId;
  if (!identifier) return res.status(400).json({ message: 'companyId is required' });

  const filter = mongoose.isValidObjectId(identifier) ? { _id: identifier } : { slug: String(identifier).toLowerCase() };
  const company = await Company.findOne({ ...filter, approvalStatus: 'approved' }).select('_id owner').lean();
  if (!company) return res.status(404).json({ message: 'Approved company not found' });

  if (company.owner) {
    const owner = await User.findById(company.owner).select('status').lean();
    if (owner?.status === 'suspended') return res.status(404).json({ message: 'Approved company not found' });
  }

  const baseInventoryFilter = { company: company._id, quantity: { $gt: 0 } };
  const inventoryFilter = { ...baseInventoryFilter };
  const serviceKey = req.query.serviceId || req.query.serviceName || req.query.service;
  if (serviceKey) {
    const serviceFilter = mongoose.isValidObjectId(serviceKey)
      ? { _id: serviceKey }
      : { name: new RegExp(`^${String(serviceKey).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    const service = await Service.findOne({ ...serviceFilter, company: company._id, status: 'Active' }).select('category').lean();
    if (service?.category) inventoryFilter.category = service.category;
  }

  let inventory = await Inventory.find(inventoryFilter)
    .select('sku name category quantity unitPrice unit')
    .sort({ category: 1, name: 1 })
    .lean();
  if (inventory.length === 0 && serviceKey) {
    inventory = await Inventory.find(baseInventoryFilter)
      .select('sku name category quantity unitPrice unit')
      .sort({ category: 1, name: 1 })
      .lean();
  }

  return res.json({
    inventory: inventory.map((item) => ({
      id: item._id,
      _id: item._id,
      sku: item.sku,
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      qty: item.quantity,
      unitPrice: item.unitPrice,
      unit: item.unit,
    })),
  });
};

exports.getInventory = async (req, res) => {
  const inventory = await Inventory.find({ company: req.company._id }).sort({ name: 1 }).lean();
  return res.json({ inventory: inventory.map((item) => ({ ...item, qty: item.quantity, threshold: item.reorderLevel })) });
};

exports.createInventoryItem = async (req, res) => {
  const data = pick(req.body, ['sku', 'name', 'category', 'quantity', 'reorderLevel', 'unitCost', 'unitPrice', 'unit', 'warehouse']);
  if (req.body.qty !== undefined) data.quantity = req.body.qty;
  if (req.body.threshold !== undefined) data.reorderLevel = req.body.threshold;
  const problem = inventoryProblem(data, true);
  if (problem) return res.status(400).json({ message: problem });
  cleanInventory(data);
  const inventory = await Inventory.create({ ...data, company: req.company._id, sku: data.sku || `SKU-${crypto.randomInt(10000, 99999)}` });
  broadcastMarketplace('inventory', req.company._id);
  return res.status(201).json({ inventory });
};

exports.updateInventoryItem = async (req, res) => {
  const updates = pick(req.body, ['sku', 'name', 'category', 'quantity', 'reorderLevel', 'unitCost', 'unitPrice', 'unit', 'warehouse']);
  if (req.body.qty !== undefined) updates.quantity = req.body.qty;
  if (req.body.threshold !== undefined) updates.reorderLevel = req.body.threshold;
  const problem = inventoryProblem(updates, false);
  if (problem) return res.status(400).json({ message: problem });
  cleanInventory(updates);
  const inventory = await Inventory.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, updates, { new: true, runValidators: true });
  if (!inventory) return res.status(404).json({ message: 'Inventory item not found' });
  broadcastMarketplace('inventory', req.company._id);
  return res.json({ inventory });
};

exports.deleteInventoryItem = async (req, res) => {
  const inventory = await Inventory.findOneAndDelete({ _id: req.params.id, company: req.company._id });
  if (!inventory) return res.status(404).json({ message: 'Inventory item not found' });
  broadcastMarketplace('inventory', req.company._id);
  return res.status(204).end();
};
