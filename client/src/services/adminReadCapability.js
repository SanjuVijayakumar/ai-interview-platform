const administratorCapabilities = new WeakSet();

export function registerAdministratorCapability(capability) {
  administratorCapabilities.add(capability);
}

export function isAdministratorCapability(capability) {
  return administratorCapabilities.has(capability);
}
