import React from 'react';

/** Keeps the navigation shell usable when one module throws during rendering. */
export class PageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected page error' };
  }
  componentDidCatch(error, info) {
    console.error(`Collections page failed (${this.props.page || 'unknown'}):`, error, info);
  }
  componentDidUpdate(prevProps) {
    if (prevProps.page !== this.props.page && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="m-5 rounded-xl border border-red-200 bg-white p-5 text-sm shadow-sm">
          <h2 className="font-semibold text-red-700">This page could not be displayed</h2>
          <p className="mt-1 text-gray-600">{this.state.message}</p>
          <p className="mt-1 text-gray-500">Other Collections modules remain available. Open the browser console for the full error.</p>
          <button className="mt-3 rounded-lg bg-[#1b4f99] px-3 py-2 text-white" onClick={() => this.setState({ hasError: false, message: '' })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}
