/**
 * Device lists in the shape GET /api/v1/devices answers with: Alexa
 * discovery endpoints, as the service builds them, whose
 * capabilities are interface objects, followed by the Alexa and
 * Alexa.EndpointHealth interfaces every endpoint has.
 */

export interface DiscoveryEndpoint {
  readonly endpointId: string;
  readonly manufacturerName: string;
  readonly friendlyName: string;
  readonly description: string;
  readonly displayCategories: readonly string[];
  readonly capabilities: readonly Readonly<Record<string, unknown>>[];
  readonly additionalAttributes: Readonly<Record<string, string>>;
}

/** One endpoint with the given capabilities (PowerController, ...). */
export function discoveryEndpoint(
  endpointId: string,
  friendlyName: string,
  capabilities: readonly string[],
  displayCategories: readonly string[] = ['LIGHT'],
): DiscoveryEndpoint {
  return {
    endpointId,
    manufacturerName: 'Node-RED',
    friendlyName,
    description: friendlyName,
    displayCategories,
    capabilities: [
      ...capabilities.map((name) => ({
        type: 'AlexaInterface',
        interface: `Alexa.${name}`,
        version: '3',
      })),
      { type: 'AlexaInterface', interface: 'Alexa', version: '3' },
      {
        type: 'AlexaInterface',
        interface: 'Alexa.EndpointHealth',
        version: '3',
        properties: {
          supported: [{ name: 'connectivity' }],
          proactivelyReported: true,
          retrievable: true,
        },
      },
    ],
    additionalAttributes: { manufacturer: 'Node-RED', model: 'Node-RED' },
  };
}

/** The list the harness serves unless a test sets another. */
export const KITCHEN_LIGHT = discoveryEndpoint('42', 'Kitchen Light', [
  'PowerController',
  'BrightnessController',
  'ColorController',
  'ColorTemperatureController',
]);
