// Copyright (c) 2026 Raahil Kulshreshtha

import React from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import './styles.css';
import { Layout } from './components/Layout';
import { NotFoundPage, RouteError } from './components/RouteError';
import { AccountsPage } from './pages/AccountsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ApprovalDetailPage } from './pages/ApprovalDetailPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AssetsPage } from './pages/AssetsPage';
import { CalendarPage } from './pages/CalendarPage';
import { CampaignDashboardPage } from './pages/CampaignDashboardPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { ContentQueuePage } from './pages/ContentQueuePage';
import { DashboardPage } from './pages/DashboardPage';
import { NewCampaignPage } from './pages/NewCampaignPage';
import { PersonaDetailPage } from './pages/PersonaDetailPage';
import { PersonaWizardPage } from './pages/PersonaWizardPage';
import { PersonasPage } from './pages/PersonasPage';
import { NewProductPage } from './pages/NewProductPage';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { ProductsPage } from './pages/ProductsPage';
import { SettingsPage } from './pages/SettingsPage';

const router = createBrowserRouter([
  {
    path: '/',
    element: <Layout />,
    // Last resort: the layout itself failed to render.
    errorElement: <RouteError standalone />,
    children: [
      {
        // A crash inside one screen keeps the sidebar and shows the error in the page area.
        errorElement: <RouteError />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'products', element: <ProductsPage /> },
          { path: 'products/new', element: <NewProductPage /> },
          { path: 'products/:id', element: <ProductDetailPage /> },
          { path: 'accounts', element: <AccountsPage /> },
          { path: 'personas', element: <PersonasPage /> },
          { path: 'personas/new', element: <PersonaWizardPage /> },
          { path: 'personas/:id', element: <PersonaDetailPage /> },
          { path: 'campaigns', element: <CampaignsPage /> },
          { path: 'campaigns/new', element: <NewCampaignPage /> },
          { path: 'campaigns/:id', element: <CampaignDashboardPage /> },
          { path: 'content', element: <ContentQueuePage /> },
          { path: 'approvals', element: <ApprovalsPage /> },
          { path: 'approvals/:id', element: <ApprovalDetailPage /> },
          { path: 'calendar', element: <CalendarPage /> },
          { path: 'assets', element: <AssetsPage /> },
          { path: 'analytics', element: <AnalyticsPage /> },
          { path: 'settings', element: <SettingsPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
