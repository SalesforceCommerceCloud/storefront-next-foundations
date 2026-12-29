/**
 * Copyright 2026 Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/** @sfdc-extension-file SFDC_EXT_SHIPPING_DELIVERY */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mockAltSiteObject } from '@/test-utils/config';
import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { ApiError, type ShopperProducts } from '@/scapi';
import type { ProductPageData } from './_app.p.$';
import { appConfigContext } from '@salesforce/storefront-next-runtime/config';
import { siteContext } from '@salesforce/storefront-next-runtime/site-context';
// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/store-locator/lib/resolve-selected-store.server', () => ({
    resolveSelectedStore: vi.fn(() => Promise.resolve({ selectedStoreInfo: null, store: null, error: null })),
}));
// @sfdc-extension-block-end SFDC_EXT_BOPIS
import { NormalizedApiError } from '@/lib/api/normalized-api-error';

const tracking = vi.hoisted(() => ({ consentKey: 'accepted', trackViewProduct: vi.fn().mockResolvedValue(true) }));
vi.mock('@salesforce/storefront-next-runtime/site-context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@salesforce/storefront-next-runtime/site-context')>()),
    useSite: () => ({ site: { id: 'test-site' }, locale: { id: 'en-US' } }),
}));

const { mockFetchProductById, mockAttemptRouteSeoFallback } = vi.hoisted(() => ({
    mockFetchProductById: vi.fn(),
    mockAttemptRouteSeoFallback: vi.fn(),
}));

vi.mock('@/lib/api/products.server', () => ({ fetchProductById: mockFetchProductById }));
vi.mock('@/lib/seo/route-fallback.server', () => ({ attemptRouteSeoFallback: mockAttemptRouteSeoFallback }));
vi.mock('@/lib/page-designer/page-loader.server', () => ({
    fetchPageWithComponentData: vi.fn(() => Promise.resolve({ id: 'pdp', regions: [] })),
}));
vi.mock('@/extensions/ratings-reviews/lib/api/reviews.server', () => ({
    getReviewsSummary: vi.fn(() => Promise.resolve({ totalCount: 0 })),
    getReviews: vi.fn(() => Promise.resolve({ reviews: [] })),
    getWriteReviewForm: vi.fn(() => Promise.resolve({})),
}));
vi.mock('@/extensions/product-content/lib/api/product-content.server', () => ({
    getReturnsAndWarranty: vi.fn(() => Promise.resolve({})),
    pdpSectionApi: {},
}));
vi.mock('@/extensions/product-content/lib/pdp-sections', () => ({ resolvePdpSections: vi.fn(() => []) }));

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return {
        ...actual,
        useRouteLoaderData: () => ({ nonce: undefined }),
        useLocation: () => ({ pathname: '/p/test-product-123', search: '', hash: '', key: 'default' }),
        useNavigation: () => ({ state: 'idle' }),
    };
});

describe('Foundations product route loader fallback', () => {
    let activeAppConfig: object = {};
    const context = {
        get: vi.fn((key) => {
            if (key === siteContext) {
                return {
                    currency: 'USD',
                    site: { ...mockAltSiteObject, id: 'test-site' },
                    locale: { id: 'en-US', preferredCurrency: 'USD' },
                };
            }
            if (key === appConfigContext) {
                return activeAppConfig;
            }
            return undefined;
        }),
    } as any;
    const invoke = async (path: string) => {
        const { loader } = await import('./_app.p.$');
        const request = new Request(`https://example.com/p/${path}`);
        return loader({
            request,
            params: { siteId: 'test-site', localeId: 'en-US', '*': path },
            context,
            url: new URL(request.url),
            pattern: '/p/*',
        });
    };

    beforeEach(() => {
        vi.clearAllMocks();
        activeAppConfig = {};
        mockAttemptRouteSeoFallback.mockResolvedValue(undefined);
    });

    test('301-redirects a stale slug from the existing product lookup', async () => {
        activeAppConfig = {
            url: {
                seoRoutes: {
                    'test-site': {
                        product: { prefix: 'p' },
                        category: { prefix: 'c', mode: 'id-suffix' },
                    },
                },
            },
        };
        mockFetchProductById.mockResolvedValueOnce({
            id: 'shoe-123',
            slug: 'current café',
            primaryCategoryId: 'category',
        });
        const { loader } = await import('./_app.p.$');
        const request = new Request('https://example.com/p/old-slug/shoe-123?color=blue');

        const response = await loader({
            request,
            params: { siteId: 'test-site', localeId: 'en-US', '*': 'stale-route-param' },
            context,
            url: new URL(request.url),
            pattern: '/p/*',
        }).then(
            () => undefined,
            (error: unknown) => error as Response
        );

        expect(response?.status).toBe(301);
        expect(response?.headers.get('Location')).toBe('/p/current%20caf%C3%A9/shoe-123?color=blue');
        expect(mockFetchProductById).toHaveBeenCalledOnce();
        expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
    });

    test('uses the unchanged .html path ID without fallback on primary success', async () => {
        mockFetchProductById.mockResolvedValue({ id: 'legacy.html', primaryCategoryId: 'category' });
        await invoke('legacy.html');
        expect(mockFetchProductById.mock.calls[0][1]).toBe('legacy.html');
        expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
    });

    test('attempts fallback once only for an authoritative path 404', async () => {
        mockFetchProductById.mockRejectedValue(foundationsLoaderError(404));
        await expect(invoke('missing')).rejects.toBeInstanceOf(Response);
        expect(mockAttemptRouteSeoFallback).toHaveBeenCalledOnce();
    });

    test('does not attempt fallback for a non-404 failure', async () => {
        mockFetchProductById.mockRejectedValue(foundationsLoaderError(500));
        await expect(invoke('failure')).rejects.toBeInstanceOf(Response);
        expect(mockAttemptRouteSeoFallback).not.toHaveBeenCalled();
    });
});

function foundationsLoaderError(status: number): NormalizedApiError {
    return new NormalizedApiError(
        new ApiError({
            status,
            statusText: 'Failure',
            headers: new Headers(),
            body: { type: 'Failure', title: 'Failure', detail: 'failure' },
            rawBody: '{}',
            url: 'https://api.example.com/products/failure',
            method: 'GET',
        })
    );
}
vi.mock('@/components/product-view', () => ({ default: () => <div data-testid="product-view" /> }));
vi.mock('@/components/product-view/child-products', () => ({ default: () => null }));
vi.mock('@/components/product-recommendations', () => ({ default: () => null }));
vi.mock('@/components/category-breadcrumbs', () => ({ default: () => null }));
vi.mock('@/components/category-breadcrumbs/skeleton', () => ({ CategoryBreadcrumbsSkeleton: () => null }));
vi.mock('@/components/region', () => ({ Region: () => null }));
vi.mock('@/components/json-ld', () => ({ JsonLd: () => null }));
vi.mock('@/components/seo-meta', () => ({ SeoMeta: () => null }));
vi.mock('@/providers/product-context', () => ({ ProductProvider: ({ children }: any) => children }));
vi.mock('@/providers/product-view', () => ({ default: ({ children }: any) => children }));
vi.mock('@/targets/ui-target', () => ({ UITarget: () => null }));
vi.mock('@/hooks/use-analytics', () => ({
    useAnalytics: () => ({ consentKey: tracking.consentKey, trackViewProduct: tracking.trackViewProduct }),
}));
vi.mock('@/lib/product/product-utils', () => ({ isProductSet: () => false, isProductBundle: () => false }));
// @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
vi.mock('@/extensions/ratings-reviews/providers/product-reviews-context', () => ({
    ProductReviewsProvider: ({ children }: any) => children,
}));
vi.mock('@/extensions/ratings-reviews/context/write-review-form-context', () => ({
    WriteReviewFormProvider: ({ children }: any) => children,
    useWriteReviewForm: () => null,
}));
// @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS
// @sfdc-extension-block-start SFDC_EXT_PRODUCT_CONTENT
vi.mock('@/extensions/product-content/context/product-content-data-context', () => ({
    ProductContentDataProvider: ({ children }: any) => children,
}));
// @sfdc-extension-block-end SFDC_EXT_PRODUCT_CONTENT
// @sfdc-extension-block-start SFDC_EXT_BNPL
vi.mock('@/extensions/bnpl/context/bnpl-context', () => ({ BnplProvider: ({ children }: any) => children }));
// @sfdc-extension-block-end SFDC_EXT_BNPL
// @sfdc-extension-block-start SFDC_EXT_BOPIS
vi.mock('@/extensions/bopis/context/pickup-context', () => ({ default: ({ children }: any) => children }));
// @sfdc-extension-block-end SFDC_EXT_BOPIS
// @sfdc-extension-block-start SFDC_EXT_SHIPPING_DELIVERY
vi.mock('@/extensions/shipping-delivery/context/shipping-delivery-context', () => ({
    ShippingDeliveryProvider: ({ children, productId }: any) => (
        <div data-testid="shipping-delivery-provider" data-product-id={productId}>
            {children}
        </div>
    ),
}));
// @sfdc-extension-block-end SFDC_EXT_SHIPPING_DELIVERY

describe('Foundations product detail route', () => {
    beforeEach(() => {
        tracking.consentKey = 'accepted';
        tracking.trackViewProduct.mockReset().mockResolvedValue(true);
    });

    const impressionData = (): ProductPageData => {
        const product = {
            id: 'foundations-product',
            name: 'Foundations Product',
        } as ShopperProducts.schemas['Product'];
        const loaderData: ProductPageData = {
            product,
            page: Promise.resolve({ id: 'pdp', typeId: 'page', aspectTypeId: 'pdp', regions: [] }),
            pageKey: product.id,
            pageUrl: '/product/foundations-product',

            // @sfdc-extension-block-start SFDC_EXT_BNPL
            bnplMessage: Promise.resolve({ paymentCount: 4, amountPerPayment: 0 }),
            bnplLearnMore: Promise.resolve({
                paymentSchedule: { amountPerPayment: 0, totalAmount: 0, schedule: [] },
                howItWorks: [],
                disclosures: '',
            }),
            // @sfdc-extension-block-end SFDC_EXT_BNPL
            // @sfdc-extension-block-start SFDC_EXT_RATINGS_REVIEWS
            reviewsSummary: {
                totalCount: 0,
                averageRating: 0,
                distribution: { oneStar: 0, twoStars: 0, threeStars: 0, fourStars: 0, fiveStars: 0 },
                basedOnLabel: '',
            },
            reviewsList: Promise.resolve({
                heading: '',
                subtitle: '',
                writeReviewButtonLabel: '',
                summary: {
                    averageRating: 0,
                    totalCount: 0,
                    basedOnLabel: '',
                    distribution: { oneStar: 0, twoStars: 0, threeStars: 0, fourStars: 0, fiveStars: 0 },
                },
                searchPlaceholder: '',
                sortOptions: [],
                reviews: [],
            }),
            writeReviewForm: Promise.resolve({
                title: '',
                overallRating: { label: '', required: true, placeholder: '' },
                reviewTitle: { label: '', placeholder: '', maxCharacters: 0 },
                reviewBody: { label: '', placeholder: '', minCharacters: 0, maxCharacters: 0 },
                recommend: { label: '', yesLabel: '', noLabel: '' },
                addPhotos: { label: '', hint: '', accept: '', maxSize: '' },
                termsText: '',
                cancelLabel: '',
                submitLabel: '',
            }),
            // @sfdc-extension-block-end SFDC_EXT_RATINGS_REVIEWS
            // @sfdc-extension-block-start SFDC_EXT_PRODUCT_CONTENT
            returnsWarranty: Promise.resolve({
                title: '',
                description: '',
                returnsPolicy: { heading: '', intro: '', conditions: [], howToReturn: [] },
                warranty: { heading: '', intro: '', whatsCovered: [], whatsNotCovered: [], claimsProcess: '' },
                exchanges: { heading: '', intro: '', process: '' },
            }),
            pdpCollapsibles: Promise.resolve([]),
            // @sfdc-extension-block-end SFDC_EXT_PRODUCT_CONTENT
        };

        return loaderData;
    };

    test('recovers the current product after consent, deduplicates Strict Mode, and aborts on unmount', async () => {
        const { default: ProductPage } = await import('./_app.p.$');
        const data = impressionData();
        tracking.consentKey = 'unknown';
        tracking.trackViewProduct.mockResolvedValueOnce(false);
        const view = render(
            <StrictMode>
                <ProductPage loaderData={data} />
            </StrictMode>
        );
        await act(async () => {});
        expect(tracking.trackViewProduct).toHaveBeenCalledTimes(1);
        tracking.consentKey = 'accepted';
        view.rerender(
            <StrictMode>
                <ProductPage loaderData={data} />
            </StrictMode>
        );
        await act(async () => {});
        expect(tracking.trackViewProduct).toHaveBeenCalledTimes(2);
        view.rerender(
            <StrictMode>
                <ProductPage loaderData={{ ...data, product: { ...data.product } }} />
            </StrictMode>
        );
        await act(async () => {});
        expect(tracking.trackViewProduct).toHaveBeenCalledTimes(2);
        tracking.trackViewProduct.mockImplementationOnce(() => new Promise<boolean>(() => {}));
        view.rerender(
            <StrictMode>
                <ProductPage loaderData={{ ...data, product: { ...data.product, id: 'variant' } }} />
            </StrictMode>
        );
        await act(async () => {});
        const signal = tracking.trackViewProduct.mock.calls[2][1] as AbortSignal;
        expect(signal.aborted).toBe(false);
        view.unmount();
        expect(signal.aborted).toBe(true);
    });

    // @sfdc-extension-block-start SFDC_EXT_SHIPPING_DELIVERY
    test('passes the product ID to the delivery provider', async () => {
        const { default: ProductPage } = await import('./_app.p.$');
        render(<ProductPage loaderData={impressionData()} />);

        expect(screen.getByTestId('shipping-delivery-provider')).toHaveAttribute(
            'data-product-id',
            'foundations-product'
        );
    });
    // @sfdc-extension-block-end SFDC_EXT_SHIPPING_DELIVERY
});
