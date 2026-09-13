import React from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { ProConfigProvider } from '@ant-design/pro-components';
import App from './App';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#246bfe', borderRadius: 6, colorBgLayout: '#f6f7f9' } }}>
      <ProConfigProvider dark={false}>
        <AntApp>
          <App />
        </AntApp>
      </ProConfigProvider>
    </ConfigProvider>
  </React.StrictMode>,
);
