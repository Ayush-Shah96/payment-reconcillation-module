import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
const Link = React.forwardRef(function Link({ href, ...props }, ref) { return <RouterLink ref={ref} to={href || '/'} {...props} />; });
export default Link;
